import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { AmbiguousSessionError, SessionNotFoundError, SessionStore, shortId } from "./store.js";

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


test("resolves a full id and a unique prefix", async () => {
  const root = tempRoot();
  try {
    const store = new SessionStore(root);
    const a = await store.create({ workspace: "/tmp/a", model: "m", title: "a" });
    await store.create({ workspace: "/tmp/b", model: "m", title: "b" });
    assert.equal((await store.resolve(a.id)).id, a.id);
    assert.equal((await store.resolve(shortId(a.id))).id, a.id);
    await assert.rejects(() => store.resolve("nope"), SessionNotFoundError);
    // workspace is only a disambiguation hint: a globally unique id resolves
    // regardless of workspace (preserving the old loadMeta cross-workspace behaviour).
    assert.equal((await store.resolve(a.id, "/tmp/b")).id, a.id);
    assert.equal((await store.resolve(shortId(a.id), "/tmp/b")).id, a.id);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("rejects an ambiguous session prefix", async () => {
  const root = tempRoot();
  try {
    const store = new SessionStore(root);
    const a = await store.create({ workspace: "/w", model: "m", title: "a" });
    const b = await store.create({ workspace: "/w", model: "m", title: "b" });
    assert.notEqual(a.id, b.id);
    // Use the real common prefix: a fixed slice can differ when the clock rolls over.
    let shared = "";
    for (let index = 0; index < Math.min(a.id.length, b.id.length); index += 1) {
      if (a.id[index] !== b.id[index]) break;
      shared += a.id[index];
    }
    assert.ok(shared.length >= 8, `common prefix too short: ${shared}`);
    await assert.rejects(() => store.resolve(shared), AmbiguousSessionError);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("renames and removes sessions", async () => {
  const root = tempRoot();
  try {
    const store = new SessionStore(root);
    const meta = await store.create({ workspace: "/tmp/w", model: "m", title: "old" });
    const renamed = await store.rename(meta.id, "  new title  ");
    assert.equal(renamed.title, "new title");
    assert.equal((await store.loadMeta(meta.id)).title, "new title");
    await assert.rejects(() => store.rename(meta.id, "   "), /must not be empty/);

    await store.remove(meta.id);
    await assert.rejects(() => store.loadMeta(meta.id), SessionNotFoundError);
    await assert.rejects(() => store.remove(meta.id), SessionNotFoundError);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("forks a session, optionally truncated, without touching the source", async () => {
  const root = tempRoot();
  try {
    const store = new SessionStore(root);
    const source = await store.create({ workspace: "/w", model: "m", title: "original" });
    await store.append(source.id, { role: "user", content: "one" });
    await store.append(source.id, { role: "assistant", content: "two" });
    await store.append(source.id, { role: "user", content: "three" });

    const full = await store.fork(source.id);
    assert.equal(full.title, "original (fork)");
    assert.equal((await store.load(full.id)).messages.length, 3);

    const cut = await store.fork(source.id, { title: "short branch", atMessage: 1 });
    assert.equal(cut.title, "short branch");
    assert.deepEqual((await store.load(cut.id)).messages.map((m) => m.content), ["one"]);

    assert.equal((await store.load(source.id)).messages.length, 3);
    await store.append(full.id, { role: "assistant", content: "branch only" });
    assert.equal((await store.load(source.id)).messages.length, 3);

    await assert.rejects(() => store.fork(source.id, { atMessage: -1 }), /non-negative/);
    await assert.rejects(() => store.fork(source.id, { atMessage: 1.5 }), /non-negative/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
