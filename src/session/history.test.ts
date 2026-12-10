import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChatMessage } from "../providers/types.js";
import { repairHistory } from "./history.js";

test("fills missing tool results after an interrupted turn", () => {
  const messages: ChatMessage[] = [
    { role: "user", content: "go" },
    {
      role: "assistant",
      content: null,
      tool_calls: [
        { id: "a", type: "function", function: { name: "read_file", arguments: "{}" } },
        { id: "b", type: "function", function: { name: "read_file", arguments: "{}" } },
      ],
    },
    { role: "tool", tool_call_id: "a", content: "ok" },
  ];
  const repaired = repairHistory(messages);
  assert.equal(repaired.length, 4);
  assert.equal(repaired[3]?.role, "tool");
  assert.match(repaired[3]?.content ?? "", /interrupted/);
});

test("drops orphan and duplicate tool messages", () => {
  const messages: ChatMessage[] = [
    { role: "tool", tool_call_id: "orphan", content: "nope" },
    { role: "user", content: "go" },
    {
      role: "assistant",
      content: null,
      tool_calls: [{ id: "a", type: "function", function: { name: "list_dir", arguments: "{}" } }],
    },
    { role: "tool", tool_call_id: "a", content: "ok" },
    { role: "tool", tool_call_id: "a", content: "duplicate" },
    { role: "assistant", content: "done" },
  ];
  const repaired = repairHistory(messages);
  assert.equal(repaired.filter((message) => message.role === "tool").length, 1);
  assert.equal(repaired.at(-1)?.content, "done");
});
