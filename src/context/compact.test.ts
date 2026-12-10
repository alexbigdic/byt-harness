import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChatMessage } from "../providers/types.js";
import { compactMessages } from "./compact.js";
import { estimateMessagesTokens } from "./tokens.js";

function conversation(turns: number, size = 300): ChatMessage[] {
  const messages: ChatMessage[] = [{ role: "system", content: "system prompt" }];
  for (let i = 0; i < turns; i += 1) {
    messages.push({ role: "user", content: `request ${i} ${"u".repeat(size)}` });
    messages.push({
      role: "assistant",
      content: `answer ${i} ${"a".repeat(size)}`,
      tool_calls: [
        {
          id: `call_${i}`,
          type: "function",
          function: { name: "read_file", arguments: JSON.stringify({ path: `f${i}.txt` }) },
        },
      ],
    });
    messages.push({ role: "tool", tool_call_id: `call_${i}`, content: `result ${i} ${"r".repeat(size)}` });
  }
  return messages;
}

test("leaves small conversations untouched", () => {
  const messages: ChatMessage[] = [
    { role: "system", content: "system" },
    { role: "user", content: "hi" },
  ];
  const result = compactMessages(messages, { contextWindow: 128_000 });
  assert.equal(result.compacted, false);
  assert.equal(result.messages, messages);
});

test("compacts long conversations under the budget", () => {
  const messages = conversation(300);
  const before = estimateMessagesTokens(messages);
  const result = compactMessages(messages, {
    contextWindow: 20_000,
    reserveTokens: 2_000,
    keepRecent: 8,
  });
  assert.equal(result.compacted, true);
  assert.ok(result.afterTokens <= result.budget, `${result.afterTokens} > ${result.budget}`);
  assert.ok(result.afterTokens < before);
  assert.equal(result.messages[0]?.role, "system");
  assert.match(result.messages[1]?.content ?? "", /^\[Compacted history\]/);
  assert.match(result.messages.at(-1)?.content ?? "", /result 299/);
});

test("compresses a 200k-token pressure history", () => {
  const messages = conversation(900, 400);
  const before = estimateMessagesTokens(messages);
  assert.ok(before > 200_000, `expected >200k tokens, got ${before}`);
  const result = compactMessages(messages, {
    contextWindow: 200_000,
    reserveTokens: 8_000,
  });
  assert.equal(result.compacted, true);
  assert.ok(result.afterTokens <= result.budget);
  assert.ok(result.afterTokens < before / 4);
});

test("does not leave orphan tool messages at the start of the recent window", () => {
  const messages: ChatMessage[] = [
    { role: "system", content: "system" },
    { role: "user", content: "go" },
    { role: "assistant", content: null, tool_calls: [
      { id: "c1", type: "function", function: { name: "read_file", arguments: "{}" } },
    ] },
    { role: "tool", tool_call_id: "c1", content: "tool output" },
    ...Array.from({ length: 7 }, (_, index): ChatMessage => ({ role: "user", content: `next ${index} ${"x".repeat(300)}` })),
  ];
  const result = compactMessages(messages, {
    contextWindow: 30,
    reserveTokens: 0,
    keepRecent: 8,
  });
  assert.equal(result.compacted, true);
  assert.notEqual(result.messages[2]?.role, "tool");
});
