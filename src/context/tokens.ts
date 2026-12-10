import type { ChatMessage } from "../providers/types.js";

/** Rough token estimate: ~4 ASCII characters or ~1 non-ASCII character per token. */
export function estimateTokens(text: string): number {
  let ascii = 0;
  let other = 0;
  for (const char of text) {
    if ((char.codePointAt(0) ?? 0) < 128) ascii += 1;
    else other += 1;
  }
  return Math.ceil(ascii / 4) + other + 1;
}

export function estimateMessageTokens(message: ChatMessage): number {
  let total = 4;
  if (message.content) total += estimateTokens(message.content);
  for (const call of message.tool_calls ?? []) {
    total += estimateTokens(call.function.name);
    total += estimateTokens(call.function.arguments);
  }
  return total;
}

export function estimateMessagesTokens(messages: ChatMessage[]): number {
  return messages.reduce((sum, message) => sum + estimateMessageTokens(message), 0);
}

export function estimateToolTokens(tools: unknown): number {
  return estimateTokens(JSON.stringify(tools));
}
