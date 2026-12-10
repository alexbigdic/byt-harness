import type {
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

  constructor(options: OpenAIProviderOptions) {
    this.baseUrl = options.baseUrl;
    this.apiKey = options.apiKey ?? "";
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.extraHeaders = options.extraHeaders ?? {};
    this.includeUsage = options.includeUsage ?? true;
  }

  async *stream(request: ChatRequest): AsyncGenerator<StreamEvent, void, void> {
    const url = chatCompletionsUrl(this.baseUrl);
    let response: Response;
    try {
      response = await this.post(url, request, this.includeUsage);
      if (
        !response.ok &&
        this.includeUsage &&
        isStreamOptionsRejection(response.status) &&
        (await response.clone().text()).includes("stream_options")
      ) {
        response = await this.post(url, request, false);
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

  private async post(url: string, request: ChatRequest, includeUsage: boolean): Promise<Response> {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept: "text/event-stream",
      ...this.extraHeaders,
    };
    if (this.apiKey) headers.authorization = `Bearer ${this.apiKey}`;

    const body: Record<string, unknown> = {
      model: request.model,
      messages: request.messages,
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

function normalizeAbort(error: unknown, signal?: AbortSignal): Error {
  if (signal?.aborted || (error instanceof Error && error.name === "AbortError")) {
    const aborted = new Error("Request aborted");
    aborted.name = "AbortError";
    return aborted;
  }
  return error instanceof Error ? error : new Error(String(error));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
