import { randomUUID } from "node:crypto";
import { AnthropicProvider } from "./anthropic.js";
import { OpenAIProvider, openCodeSessionHeaders } from "./openai.js";
import type { Provider } from "./types.js";

export type ProviderKind = "openai" | "anthropic";

export const PROVIDER_KINDS: readonly ProviderKind[] = ["openai", "anthropic"];

export function isProviderKind(value: string): value is ProviderKind {
  return (PROVIDER_KINDS as readonly string[]).includes(value);
}

export interface CreateProviderOptions {
  kind: ProviderKind;
  baseUrl: string;
  apiKey: string;
  /** Used for the OpenCode Go routing header on the OpenAI-compatible path. */
  sessionId?: string;
  maxTokens?: number;
}

/** Build the provider selected by configuration. */
export function createProvider(options: CreateProviderOptions): Provider {
  if (options.kind === "anthropic") {
    return new AnthropicProvider({
      baseUrl: options.baseUrl,
      apiKey: options.apiKey,
      ...(options.maxTokens !== undefined ? { defaultMaxTokens: options.maxTokens } : {}),
    });
  }
  return new OpenAIProvider({
    baseUrl: options.baseUrl,
    apiKey: options.apiKey,
    extraHeaders: openCodeSessionHeaders(options.baseUrl, options.sessionId ?? randomUUID()),
  });
}

export { AnthropicProvider } from "./anthropic.js";
export { OpenAIProvider } from "./openai.js";
