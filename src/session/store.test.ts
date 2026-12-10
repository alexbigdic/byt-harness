import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { SessionNotFoundError, SessionStore } from "./store.js";

function tempRoot(): string {
  return mkdtempSync(join(tmpdir(), "byt-session-"));
}

test("creates, appends, and loads a session", async () => {
  const root = tempRoot();
  try {
    const store = new SessionStore(root);
    const meta = await store.create({ workspace: "/tmp/ws", model: "test-model", title: "fix tests" });
    await store.append(meta.id, { role: "user", content: "hello" });
    await store.append(meta.id, { role: "assistant", content: "hi" });
    const loaded = await store.load(meta.id);
    assert.equal(loaded.meta.workspace, "/tmp/ws");
    assert.equal(loaded.meta.model, "test-model");
    assert.equal(loaded.messages.length, 2);
    assert.equal(loaded.messages[1]?.content, "hi");
    assert.equal(loaded.skippedLines, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("resumes the latest session for a workspace", async () => {
  const root = tempRoot();
  try {
    const store = new SessionStore(root);
    const first = await store.create({ workspace: "/tmp/a", model: "m", title: "a" });
    const second = await store.create({ workspace: "/tmp/b", model: "m", title: "b" });
    await store.touch(first.id);
    assert.equal((await store.latest("/tmp/a"))?.id, first.id);
    assert.equal((await store.latest("/tmp/b"))?.id, second.id);
    assert.equal(await store.latest("/tmp/c"), undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("skips a truncated final transcript line", async () => {
  const root = tempRoot();
  try {
    const store = new SessionStore(root);
    const meta = await store.create({ workspace: "/tmp/ws", model: "m", title: "t" });
    const path = join(store.dir(meta.id), "transcript.jsonl");
    writeFileSync(
      path,
      '{"ts":"now","message":{"role":"user","content":"ok"}}\n{"ts":"now","message":{"role":"assistant"',
      "utf8",
    );
    const loaded = await store.load(meta.id);
    assert.equal(loaded.messages.length, 1);
    assert.equal(loaded.skippedLines, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("rejects path-like session ids", async () => {
  const root = tempRoot();
  try {
    const store = new SessionStore(root);
    await assert.rejects(() => store.loadMeta("../escape"), /invalid session id/);
    await assert.rejects(() => store.loadMeta("missing"), SessionNotFoundError);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
