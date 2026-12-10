import type { ChatMessage } from "../providers/types.js";
import { estimateMessagesTokens } from "./tokens.js";

export interface CompactOptions {
  contextWindow: number;
  /** Fraction of the window we are willing to fill (default 0.8). */
  threshold?: number;
  /** Output tokens plus tool-schema tokens to reserve. */
  reserveTokens?: number;
  /** Number of recent messages to keep verbatim (default 8). */
  keepRecent?: number;
}

export interface CompactResult {
  messages: ChatMessage[];
  compacted: boolean;
  beforeTokens: number;
  afterTokens: number;
  budget: number;
}

const SUMMARY_MARKER = "[Compacted history]";

export function compactMessages(
  messages: ChatMessage[],
  options: CompactOptions,
): CompactResult {
  const beforeTokens = estimateMessagesTokens(messages);
  const threshold = options.threshold ?? 0.8;
  const reserve = options.reserveTokens ?? 0;
  const budget = Math.max(256, Math.floor(options.contextWindow * threshold) - reserve);
  if (beforeTokens <= budget) {
    return { messages, compacted: false, beforeTokens, afterTokens: beforeTokens, budget };
  }

  const system = messages[0]?.role === "system" ? [messages[0]] : [];
  const conversation = messages.slice(system.length);
  const keepRecent = options.keepRecent ?? 8;
  let split = Math.max(0, conversation.length - keepRecent);
  while (split > 0 && conversation[split]?.role === "tool") split -= 1;

  const older = conversation.slice(0, split);
  let recent = conversation.slice(split);
  while (recent[0]?.role === "tool") recent.shift();

  const summary = summarize(older, Math.max(2_000, Math.min(12_000, budget * 3)));
  let candidate: ChatMessage[] = [
    ...system,
    { role: "user", content: `${SUMMARY_MARKER}\n${summary}` },
    ...recent,
  ];

  while (estimateMessagesTokens(candidate) > budget && recent.length > 1) {
    recent = recent.slice(1);
    while (recent[0]?.role === "tool") recent = recent.slice(1);
    candidate = [
      ...system,
      { role: "user", content: `${SUMMARY_MARKER}\n${summary}` },
      ...recent,
    ];
  }

  if (estimateMessagesTokens(candidate) > budget) {
    candidate = truncateToBudget(candidate, budget);
  }

  return {
    messages: candidate,
    compacted: true,
    beforeTokens,
    afterTokens: estimateMessagesTokens(candidate),
    budget,
  };
}

function summarize(messages: ChatMessage[], maxChars: number): string {
  const parts: string[] = [];
  for (const message of messages) {
    if (message.role === "user") {
      parts.push(`User: ${oneLine(message.content, 600)}`);
    } else if (message.role === "assistant") {
      if (message.content) parts.push(`Assistant: ${oneLine(message.content, 500)}`);
      for (const call of message.tool_calls ?? []) {
        parts.push(`Tool call ${call.function.name}(${oneLine(call.function.arguments, 300)})`);
      }
    } else if (message.role === "tool") {
      parts.push(`Tool result: ${oneLine(message.content, 400)}`);
    } else if (message.role === "system") {
      parts.push(`System: ${oneLine(message.content, 300)}`);
    }
  }
  const joined = parts.join("\n");
  if (joined.length <= maxChars) return joined;
  const head = joined.slice(0, Math.floor(maxChars * 0.65));
  const tail = joined.slice(-Math.floor(maxChars * 0.25));
  return `${head}\n[…older context omitted…]\n${tail}`;
}

function oneLine(text: string | null | undefined, limit: number): string {
  if (!text) return "";
  const collapsed = text.replace(/\s+/g, " ").trim();
  return collapsed.length <= limit ? collapsed : `${collapsed.slice(0, limit)}…`;
}

function truncateToBudget(messages: ChatMessage[], budget: number): ChatMessage[] {
  if (messages.length === 0) return messages;
  const perMessage = Math.max(200, Math.floor((budget * 3) / messages.length));
  return messages.map((message) => {
    if (message.role === "assistant" && message.tool_calls?.length) {
      return message;
    }
    if (message.content && message.content.length > perMessage) {
      return { ...message, content: `${message.content.slice(0, perMessage)}…` };
    }
    return message;
  });
}
