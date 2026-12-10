import type { ChatMessage } from "../providers/types.js";

/**
 * Repairs a transcript that was interrupted mid tool-call: missing tool
 * results are filled in and orphan tool messages are dropped so the next
 * provider request is valid.
 */
export function repairHistory(messages: ChatMessage[]): ChatMessage[] {
  const repaired: ChatMessage[] = [];
  let pending: Array<{ id: string }> | undefined;
  let seen = new Set<string>();

  const flush = (): void => {
    if (!pending) return;
    for (const call of pending) {
      if (seen.has(call.id)) continue;
      repaired.push({
        role: "tool",
        tool_call_id: call.id,
        content: "Error: run interrupted before the tool result was recorded.",
      });
    }
    pending = undefined;
    seen = new Set();
  };

  for (const message of messages) {
    if (message.role === "assistant") {
      flush();
      repaired.push(message);
      if (message.tool_calls && message.tool_calls.length > 0) {
        pending = message.tool_calls;
        seen = new Set();
      }
      continue;
    }

    if (message.role === "tool") {
      if (!pending) continue;
      const known = pending.some((call) => call.id === message.tool_call_id);
      if (!known || seen.has(message.tool_call_id ?? "")) continue;
      repaired.push(message);
      seen.add(message.tool_call_id ?? "");
      if (seen.size === pending.length) {
        pending = undefined;
        seen = new Set();
      }
      continue;
    }

    flush();
    repaired.push(message);
  }

  flush();
  return repaired;
}
