export type Role = "system" | "user" | "assistant" | "tool";

export interface ToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
}

export interface ImageInput {
  /** HTTP(S) URL or a data: URL such as data:image/png;base64,... */
  url: string;
  detail?: "auto" | "low" | "high";
}

export interface ChatMessage {
  role: Role;
  content?: string | null;
  /** Image attachments for user messages (sent as OpenAI-style content parts). */
  images?: ImageInput[];
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  name?: string;
}

export interface ToolDefinition {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface Usage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface ChatRequest {
  model: string;
  messages: ChatMessage[];
  tools?: ToolDefinition[];
  maxTokens?: number;
  temperature?: number;
  signal?: AbortSignal;
}

export type StreamEvent =
  | { type: "text_delta"; text: string }
  | {
      type: "tool_call_delta";
      index: number;
      id?: string;
      name?: string;
      argumentsDelta?: string;
    }
  | { type: "usage"; usage: Usage }
  | { type: "finish"; reason: string | null }
  | { type: "error"; error: Error };

export interface Provider {
  readonly name: string;
  stream(request: ChatRequest): AsyncGenerator<StreamEvent, void, void>;
}
