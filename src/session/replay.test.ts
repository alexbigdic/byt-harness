import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { replayTrace } from "./replay.js";

test("replays assistant, tool, and compaction events", async () => {
  const dir = mkdtempSync(join(tmpdir(), "byt-replay-"));
  try {
    const path = join(dir, "trace.jsonl");
    const lines = [
      { type: "run_start", model: "m", workspace: "/tmp/ws" },
      { type: "assistant", content: "I will read the file.", tool_calls: [{ name: "read_file", arguments: "{\"path\":\"a\"}" }] },
      { type: "tool_result", name: "read_file", ok: true, content: "hello" },
      { type: "context_compact", before_tokens: 1000, after_tokens: 200 },
      { type: "error", message: "boom" },
    ];
    writeFileSync(path, `${lines.map((line) => JSON.stringify(line)).join("\n")}\nnot-json\n`, "utf8");
    let output = "";
    const result = await replayTrace(path, (text) => {
      output += text;
    });
    assert.equal(result.events, 5);
    assert.equal(result.skippedLines, 1);
    assert.match(output, /I will read the file/);
    assert.match(output, /→ read_file/);
    assert.match(output, /hello/);
    assert.match(output, /1000 → 200/);
    assert.match(output, /boom/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
