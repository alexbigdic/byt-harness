import type {
  ChatMessage,
  ChatRequest,
  Provider,
  StreamEvent,
  Usage,
} from "./types.js";
import { parseSse } from "./sse.js";

export interface OpenAIProviderOptions {
  baseUrl: string;
  apiKey?: string;
  fetchImpl?: typeof fetch;
  extraHeaders?: Record<string, string>;
  /** Ask the server to include token usage in the final stream chunk. */
  includeUsage?: boolean;
  /** Retries for transient HTTP or network failures (default: 2). */
  maxRetries?: number;
  /** Base delay for exponential backoff in milliseconds (default: 500). */
  retryBaseMs?: number;
  /** Maximum delay between retries in milliseconds (default: 30_000). */
  maxRetryDelayMs?: number;
  /** Test seam for retry delays. */
  sleep?: (ms: number) => Promise<void>;
}

/**
 * OpenCode Go requires a stable session header to route and cache requests.
 * Only emit it for the Go inference endpoint; other OpenAI-compatible
 * providers should not receive an unfamiliar header.
 */
export function openCodeSessionHeaders(
  baseUrl: string,
  sessionId: string,
): Record<string, string> | undefined {
  try {
    const url = new URL(baseUrl);
    return url.hostname === "opencode.ai" && url.pathname.startsWith("/inference/go")
      ? { "x-opencode-session": sessionId }
      : undefined;
  } catch {
    return undefined;
  }
}

export class ProviderHttpError extends Error {
  constructor(
    readonly status: number,
    readonly bodyText: string,
    readonly url: string,
  ) {
    const detail = bodyText.trim().slice(0, 500);
    super(`HTTP ${status} from ${url}${detail ? `: ${detail}` : ""}`);
    this.name = "ProviderHttpError";
  }
}

export class OpenAIProvider implements Provider {
  readonly name = "openai-compatible";

  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly fetchImpl: typeof fetch;
  private readonly extraHeaders: Record<string, string>;
  private readonly includeUsage: boolean;
  private readonly maxRetries: number;
  private readonly retryBaseMs: number;
  private readonly maxRetryDelayMs: number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(options: OpenAIProviderOptions) {
    this.baseUrl = options.baseUrl;
    this.apiKey = options.apiKey ?? "";
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.extraHeaders = options.extraHeaders ?? {};
    this.includeUsage = options.includeUsage ?? true;
    this.maxRetries = Math.max(0, Math.floor(options.maxRetries ?? 2));
    this.retryBaseMs = Math.max(0, options.retryBaseMs ?? 500);
    this.maxRetryDelayMs = Math.max(0, options.maxRetryDelayMs ?? 30_000);
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  async *stream(request: ChatRequest): AsyncGenerator<StreamEvent, void, void> {
    const url = chatCompletionsUrl(this.baseUrl);
    let response: Response;
    try {
      response = await this.postWithRetry(url, request, this.includeUsage);
      if (
        !response.ok &&
        this.includeUsage &&
        isStreamOptionsRejection(response.status) &&
        (await response.clone().text()).includes("stream_options")
      ) {
        response = await this.postWithRetry(url, request, false);
      }
    } catch (error) {
      yield { type: "error", error: normalizeAbort(error, request.signal) };
      return;
    }

    if (!response.ok) {
      let bodyText = "";
      try {
        bodyText = await response.text();
      } catch {
        // Ignore body read failures; the status is still useful.
      }
      yield { type: "error", error: new ProviderHttpError(response.status, bodyText, url) };
      return;
    }
    if (!response.body) {
      yield { type: "error", error: new Error(`No response body from ${url}`) };
      return;
    }

    let finishReason: string | null = null;
    try {
      for await (const data of parseSse(response.body)) {
        if (data === "[DONE]") break;
        let chunk: OpenAIChunk;
        try {
          chunk = JSON.parse(data) as OpenAIChunk;
        } catch {
          continue;
        }
        if (chunk.error) {
          yield { type: "error", error: new Error(chunk.error.message ?? JSON.stringify(chunk.error)) };
          return;
        }
        const choice = chunk.choices?.[0];
        if (choice) {
          const delta = choice.delta;
          if (delta && typeof delta.content === "string" && delta.content.length > 0) {
            yield { type: "text_delta", text: delta.content };
          }
          if (delta && Array.isArray(delta.tool_calls)) {
            for (const rawCall of delta.tool_calls) {
              if (!isRecord(rawCall)) continue;
              const fn = isRecord(rawCall.function) ? rawCall.function : {};
              const index = typeof rawCall.index === "number" ? rawCall.index : 0;
              const id = typeof rawCall.id === "string" && rawCall.id !== "" ? rawCall.id : undefined;
              const name = typeof fn.name === "string" && fn.name !== "" ? fn.name : undefined;
              const argumentsDelta =
                typeof fn.arguments === "string" && fn.arguments !== "" ? fn.arguments : undefined;
              if (id !== undefined || name !== undefined || argumentsDelta !== undefined) {
                yield { type: "tool_call_delta", index, id, name, argumentsDelta };
              }
            }
          }
          if (typeof choice.finish_reason === "string") {
            finishReason = choice.finish_reason;
          }
        }
        if (chunk.usage) {
          yield { type: "usage", usage: toUsage(chunk.usage) };
        }
      }
    } catch (error) {
      yield { type: "error", error: normalizeAbort(error, request.signal) };
      return;
    }
    yield { type: "finish", reason: finishReason };
  }

  private async postWithRetry(
    url: string,
    request: ChatRequest,
    includeUsage: boolean,
  ): Promise<Response> {
    let attempt = 0;
    for (;;) {
      let response: Response;
      try {
        response = await this.post(url, request, includeUsage);
      } catch (error) {
        if (!isRetryableNetworkError(error, request.signal) || attempt >= this.maxRetries) {
          throw error;
        }
        await this.waitBeforeRetry(attempt, undefined, request.signal);
        attempt += 1;
        continue;
      }

      if (!isRetryableStatus(response.status) || attempt >= this.maxRetries) {
        return response;
      }

      const retryAfterMs = parseRetryAfter(response.headers.get("retry-after"));
      await cancelResponseBody(response);
      await this.waitBeforeRetry(attempt, retryAfterMs, request.signal);
      attempt += 1;
    }
  }

  private async waitBeforeRetry(
    attempt: number,
    retryAfterMs: number | undefined,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    const backoff = this.retryBaseMs * 2 ** attempt;
    const delay = Math.min(this.maxRetryDelayMs, retryAfterMs ?? backoff);
    await sleepWithAbort(this.sleep, delay, signal);
  }

  private async post(url: string, request: ChatRequest, includeUsage: boolean): Promise<Response> {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept: "text/event-stream",
      ...this.extraHeaders,
    };
    if (this.apiKey) headers.authorization = `Bearer ${this.apiKey}`;

    const body: Record<string, unknown> = {
      model: request.model,
      messages: request.messages.map(toWireMessage),
      stream: true,
    };
    if (request.tools && request.tools.length > 0) body.tools = request.tools;
    if (request.maxTokens !== undefined) body.max_tokens = request.maxTokens;
    if (request.temperature !== undefined) body.temperature = request.temperature;
    if (includeUsage) body.stream_options = { include_usage: true };

    return this.fetchImpl(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: request.signal,
    });
  }
}

/**
 * OpenAI-compatible APIs only accept images as content parts on user
 * messages, so a message carrying `images` is rewritten at the wire boundary.
 * The internal ChatMessage shape stays text-only everywhere else.
 */
export function toWireMessage(message: ChatMessage): Record<string, unknown> {
  if (!message.images || message.images.length === 0) {
    const { images: _images, ...rest } = message;
    return rest as Record<string, unknown>;
  }
  const parts: Array<Record<string, unknown>> = [];
  if (typeof message.content === "string" && message.content !== "") {
    parts.push({ type: "text", text: message.content });
  }
  for (const image of message.images) {
    parts.push({
      type: "image_url",
      image_url: image.detail ? { url: image.url, detail: image.detail } : { url: image.url },
    });
  }
  const { images: _images, content: _content, ...rest } = message;
  return { ...rest, content: parts };
}

interface OpenAIChunk {
  choices?: Array<{
    delta?: {
      content?: unknown;
      tool_calls?: unknown;
    };
    finish_reason?: unknown;
  }>;
  usage?: {
    prompt_tokens?: unknown;
    completion_tokens?: unknown;
    total_tokens?: unknown;
  };
  error?: { message?: string };
}

function toUsage(raw: NonNullable<OpenAIChunk["usage"]>): Usage {
  const promptTokens = typeof raw.prompt_tokens === "number" ? raw.prompt_tokens : 0;
  const completionTokens = typeof raw.completion_tokens === "number" ? raw.completion_tokens : 0;
  const totalTokens =
    typeof raw.total_tokens === "number" ? raw.total_tokens : promptTokens + completionTokens;
  return { promptTokens, completionTokens, totalTokens };
}

function chatCompletionsUrl(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, "");
  return /\/chat\/completions$/.test(trimmed) ? trimmed : `${trimmed}/chat/completions`;
}

function isStreamOptionsRejection(status: number): boolean {
  return status === 400 || status === 422;
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

function isRetryableNetworkError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return false;
  return !(error instanceof Error && error.name === "AbortError");
}

function parseRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const date = Date.parse(value);
  if (!Number.isNaN(date)) return Math.max(0, date - Date.now());
  return undefined;
}

async function cancelResponseBody(response: Response): Promise<void> {
  if (!response.body) return;
  try {
    await response.body.cancel();
  } catch {
    // The connection may already be closed; retrying is still safe.
  }
}

async function sleepWithAbort(
  sleep: (ms: number) => Promise<void>,
  ms: number,
  signal: AbortSignal | undefined,
): Promise<void> {
  if (!signal) {
    await sleep(ms);
    return;
  }
  if (signal.aborted) throw abortError();
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      reject(abortError());
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function abortError(): Error {
  const error = new Error("Request aborted");
  error.name = "AbortError";
  return error;
}

function normalizeAbort(error: unknown, signal?: AbortSignal): Error {
  if (signal?.aborted || (error instanceof Error && error.name === "AbortError")) {
    return abortError();
  }
  return error instanceof Error ? error : new Error(String(error));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
