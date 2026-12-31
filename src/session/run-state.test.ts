import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  clearRunStateFrom,
  InvalidRunStateError,
  loadRunStateFrom,
  newRunState,
  runStateMatchesMessages,
  saveRunStateTo,
} from "./run-state.js";
import type { ChatMessage } from "../providers/types.js";

async function tempDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), "byt-run-state-"));
}

function sampleState() {
  return newRunState({
    sessionId: "session-1",
    model: "test-model",
    prompt: "finish the task",
    images: [{ url: "data:image/png;base64,aGVsbG8=" }],
    transcriptLength: 2,
    runId: "run-1",
    now: "2026-01-01T00:00:00.000Z",
  });
}

test("run state round-trips and is written as readable JSON", async () => {
  const dir = await tempDir();
  try {
    const state = sampleState();
    assert.equal(state.status, "running");
    assert.equal(state.totalTokens, 0);
    state.totalTokens = 123;
    state.calls.call_1 = {
      name: "write_file",
      status: "completed",
      result: { ok: true, content: "written" },
    };
    await saveRunStateTo(dir, state);
    assert.deepEqual(await loadRunStateFrom(dir), state);
    const raw = JSON.parse(await readFile(join(dir, "run.json"), "utf8"));
    assert.equal(raw.calls.call_1.result.content, "written");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("absent run state is null while corrupt or incomplete state is rejected", async () => {
  const dir = await tempDir();
  try {
    assert.equal(await loadRunStateFrom(dir), null);
    await writeFile(join(dir, "run.json"), "{not json", "utf8");
    await assert.rejects(() => loadRunStateFrom(dir), InvalidRunStateError);
    await writeFile(
      join(dir, "run.json"),
      JSON.stringify({ ...sampleState(), status: "running", totalTokens: -1 }),
      "utf8",
    );
    await assert.rejects(() => loadRunStateFrom(dir), /invalid run state/);
    await writeFile(
      join(dir, "run.json"),
      JSON.stringify({ ...sampleState(), calls: { bad: { name: "x", status: "unknown" } } }),
      "utf8",
    );
    await assert.rejects(() => loadRunStateFrom(dir), InvalidRunStateError);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("state only matches the transcript beginning at its recorded prompt", () => {
  const state = sampleState();
  const messages: ChatMessage[] = [
    { role: "user", content: "earlier" },
    { role: "assistant", content: "earlier answer" },
    { role: "user", content: "finish the task" },
    { role: "assistant", content: null, tool_calls: [] },
  ];
  assert.equal(runStateMatchesMessages(state, messages), true);
  assert.equal(
    runStateMatchesMessages(state, [{ role: "user", content: "unrelated" }]),
    false,
  );
  assert.equal(
    runStateMatchesMessages(state, [
      { role: "user", content: "earlier" },
      { role: "assistant", content: "not the start" },
    ]),
    false,
  );
});

test("clear removes only the run it was asked to clear", async () => {
  const dir = await tempDir();
  try {
    await mkdir(dir, { recursive: true });
    await saveRunStateTo(dir, sampleState());
    await clearRunStateFrom(dir, "another-run");
    assert.notEqual(await loadRunStateFrom(dir), null);
    await clearRunStateFrom(dir, "run-1");
    assert.equal(await loadRunStateFrom(dir), null);
    await saveRunStateTo(dir, sampleState());
    await clearRunStateFrom(dir);
    assert.equal(await loadRunStateFrom(dir), null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("clear tolerates a corrupt checkpoint when a run id is checked", async () => {
  const dir = await tempDir();
  try {
    await writeFile(join(dir, "run.json"), "{broken", "utf8");
    await clearRunStateFrom(dir, "run-1");
    await assert.rejects(() => loadRunStateFrom(dir), InvalidRunStateError);
    await clearRunStateFrom(dir);
    assert.equal(await loadRunStateFrom(dir), null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
