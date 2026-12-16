import { parseSse } from "./sse.js";
import type {
  ChatMessage,
  ChatRequest,
  Provider,
  StreamEvent,
  ToolDefinition,
  Usage,
} from "./types.js";

export interface AnthropicProviderOptions {
  /** Base URL such as https://api.anthropic.com/v1 (the default). */
  baseUrl?: string;
  apiKey?: string;
  fetchImpl?: typeof fetch;
  /** Anthropic requires max_tokens; used when the request does not set one. */
  defaultMaxTokens?: number;
  version?: string;
}

const DEFAULT_BASE_URL = "https://api.anthropic.com/v1";
const DEFAULT_MAX_TOKENS = 4096;
const DEFAULT_VERSION = "2023-06-01";

export class AnthropicProvider implements Provider {
  readonly name = "anthropic";

  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly fetchImpl: typeof fetch;
  private readonly defaultMaxTokens: number;
  private readonly version: string;

  constructor(options: AnthropicProviderOptions = {}) {
    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.apiKey = options.apiKey ?? "";
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.defaultMaxTokens = options.defaultMaxTokens ?? DEFAULT_MAX_TOKENS;
    this.version = options.version ?? DEFAULT_VERSION;
  }

  async *stream(request: ChatRequest): AsyncGenerator<StreamEvent, void, void> {
    const url = this.baseUrl.endsWith("/messages") ? this.baseUrl : `${this.baseUrl}/messages`;
    const body = toAnthropicRequest(request, this.defaultMaxTokens);
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "text/event-stream",
          "anthropic-version": this.version,
          ...(this.apiKey ? { "x-api-key": this.apiKey } : {}),
        },
        body: JSON.stringify(body),
        signal: request.signal,
      });
    } catch (error) {
      yield { type: "error", error: normalizeAbort(error, request.signal) };
      return;
    }
    if (!response.ok) {
      let text = "";
      try {
        text = await response.text();
      } catch {
        // The status alone is still useful.
      }
      yield {
        type: "error",
        error: new Error(`HTTP ${response.status} from ${url}${text ? `: ${text.slice(0, 500)}` : ""}`),
      };
      return;
    }
    if (!response.body) {
      yield { type: "error", error: new Error(`No response body from ${url}`) };
      return;
    }

    let promptTokens = 0;
    let outputTokens = 0;
    const toolIndexes = new Map<number, number>();
    let nextToolIndex = 0;
    let finishReason: string | null = null;

    try {
      for await (const data of parseSse(response.body)) {
        let event: AnthropicEvent;
        try {
          event = JSON.parse(data) as AnthropicEvent;
        } catch {
          continue;
        }
        if (event.type === "error") {
          yield { type: "error", error: new Error(event.error?.message ?? "Anthropic stream error") };
          return;
        }
        if (event.type === "message_start" && event.message?.usage) {
          promptTokens = event.message.usage.input_tokens ?? 0;
        } else if (event.type === "content_block_start" && event.content_block?.type === "tool_use") {
          const blockIndex = event.index ?? 0;
          const toolIndex = nextToolIndex;
          nextToolIndex += 1;
          toolIndexes.set(blockIndex, toolIndex);
          yield {
            type: "tool_call_delta",
            index: toolIndex,
            id: event.content_block.id,
            name: event.content_block.name,
          };
        } else if (event.type === "content_block_delta" && event.delta) {
          if (event.delta.type === "text_delta" && event.delta.text) {
            yield { type: "text_delta", text: event.delta.text };
          } else if (event.delta.type === "input_json_delta" && event.delta.partial_json) {
            yield {
              type: "tool_call_delta",
              index: toolIndexes.get(event.index ?? 0) ?? 0,
              argumentsDelta: event.delta.partial_json,
            };
          }
        } else if (event.type === "message_delta") {
          outputTokens = event.usage?.output_tokens ?? outputTokens;
          if (event.delta?.stop_reason) finishReason = mapStopReason(event.delta.stop_reason);
          const usage: Usage = {
            promptTokens,
            completionTokens: outputTokens,
            totalTokens: promptTokens + outputTokens,
          };
          if (usage.totalTokens > 0) yield { type: "usage", usage };
        }
      }
    } catch (error) {
      yield { type: "error", error: normalizeAbort(error, request.signal) };
      return;
    }
    yield { type: "finish", reason: finishReason };
  }
}

/** Convert the harness's OpenAI-shaped request into an Anthropic Messages request. */
export function toAnthropicRequest(
  request: ChatRequest,
  defaultMaxTokens = DEFAULT_MAX_TOKENS,
): Record<string, unknown> {
  const system: string[] = [];
  const messages: Array<{ role: "user" | "assistant"; content: unknown[] }> = [];

  const push = (role: "user" | "assistant", block: unknown): void => {
    const last = messages.at(-1);
    if (last && last.role === role) last.content.push(block);
    else messages.push({ role, content: [block] });
  };

  for (const message of request.messages) {
    if (message.role === "system") {
      if (message.content) system.push(message.content);
      continue;
    }
    if (message.role === "user") {
      for (const block of userBlocks(message)) push("user", block);
      continue;
    }
    if (message.role === "assistant") {
      if (message.content) push("assistant", { type: "text", text: message.content });
      for (const call of message.tool_calls ?? []) {
        let input: unknown = {};
        try {
          input = call.function.arguments ? JSON.parse(call.function.arguments) : {};
        } catch {
          input = {};
        }
        push("assistant", { type: "tool_use", id: call.id, name: call.function.name, input });
      }
      continue;
    }
    if (message.role === "tool") {
      push("user", {
        type: "tool_result",
        tool_use_id: message.tool_call_id,
        content: message.content ?? "",
      });
    }
  }

  return {
    model: request.model,
    max_tokens: request.maxTokens ?? defaultMaxTokens,
    ...(system.length > 0 ? { system: system.join("\n\n") } : {}),
    messages,
    ...(request.tools && request.tools.length > 0
      ? { tools: request.tools.map(toAnthropicTool) }
      : {}),
    ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
    stream: true,
  };
}

function toAnthropicTool(tool: ToolDefinition): Record<string, unknown> {
  return {
    name: tool.function.name,
    description: tool.function.description,
    input_schema: tool.function.parameters,
  };
}

function userBlocks(message: ChatMessage): unknown[] {
  const blocks: unknown[] = [];
  const images = message.images ?? [];
  for (const image of images) {
    const parsed = parseImageDataUrl(image.url);
    if (parsed) {
      blocks.push({
        type: "image",
        source: { type: "base64", media_type: parsed.mediaType, data: parsed.data },
      });
    }
  }
  if (message.content) blocks.push({ type: "text", text: message.content });
  if (blocks.length === 0) blocks.push({ type: "text", text: "" });
  return blocks;
}

function parseImageDataUrl(
  url: string,
): { mediaType: string; data: string } | undefined {
  const match = /^data:(image\/(?:png|jpeg|webp|gif));base64,(.+)$/.exec(url);
  return match ? { mediaType: match[1]!, data: match[2]! } : undefined;
}

function mapStopReason(reason: string): string {
  if (reason === "tool_use") return "tool_calls";
  if (reason === "max_tokens") return "length";
  if (reason === "end_turn" || reason === "stop_sequence") return "stop";
  return reason;
}

function normalizeAbort(error: unknown, signal?: AbortSignal): Error {
  if (signal?.aborted || (error instanceof Error && error.name === "AbortError")) {
    const aborted = new Error("Request aborted");
    aborted.name = "AbortError";
    return aborted;
  }
  return error instanceof Error ? error : new Error(String(error));
}

interface AnthropicEvent {
  type?: string;
  index?: number;
  message?: { usage?: { input_tokens?: number; output_tokens?: number } };
  content_block?: { type?: string; id?: string; name?: string };
  delta?: {
    type?: string;
    text?: string;
    partial_json?: string;
    stop_reason?: string;
  };
  usage?: { output_tokens?: number };
  error?: { message?: string };
}
