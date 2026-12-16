import assert from "node:assert/strict";
import { appendFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { MemoryStore, tokenize } from "./store.js";

async function tempStore(): Promise<{ store: MemoryStore; dir: string }> {
  const dir = await mkdtemp(join(tmpdir(), "byt-memory-"));
  return { store: new MemoryStore(join(dir, "memories.jsonl")), dir };
}

test("adds, lists and removes memories", async () => {
  const { store, dir } = await tempStore();
  try {
    const first = await store.add({ text: "The project uses pnpm", tags: ["Tooling"] });
    const second = await store.add({ text: "Tests run with node --test" });
    assert.equal(first.tags[0], "tooling");
    assert.deepEqual((await store.list()).map((record) => record.id), [first.id, second.id]);
    await assert.rejects(() => store.add({ text: "   " }), /must not be empty/);
    const removed = await store.remove(first.id);
    assert.equal(removed.id, first.id);
    await assert.rejects(() => store.remove(first.id), /not found/);
    assert.equal((await store.list()).length, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("search ranks the most relevant memory first", async () => {
  const { store, dir } = await tempStore();
  try {
    await store.add({ text: "The deploy pipeline uses GitHub Actions", tags: ["deploy"] });
    await store.add({ text: "Lunch options near the office are limited" });
    await store.add({ text: "Rollback the deploy with the previous tag", tags: ["deploy", "rollback"] });
    const hits = await store.search("deploy rollback");
    assert.ok(hits.length >= 2);
    assert.match(hits[0]!.text, /Rollback the deploy/);
    assert.ok(hits[0]!.score >= hits[1]!.score);
    assert.deepEqual(await store.search("zzzz-nothing"), []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("search scopes by workspace and skips corrupt lines", async () => {
  const { store, dir } = await tempStore();
  try {
    await store.add({ text: "shared fact about caching", workspace: null });
    await store.add({ text: "workspace a caching detail", workspace: "/tmp/a" });
    await store.add({ text: "workspace b caching detail", workspace: "/tmp/b" });
    await appendFile(store.path, "{not json}\n");
    const scoped = await store.search("caching", { workspace: "/tmp/a" });
    assert.equal(scoped.length, 2);
    assert.ok(scoped.some((hit) => hit.workspace === null));
    assert.ok(scoped.every((hit) => hit.workspace !== "/tmp/b"));
    assert.equal((await store.list()).length, 3);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("enforces limits and tokenizes non-ASCII text", async () => {
  const { store, dir } = await tempStore();
  try {
    await assert.rejects(() => store.add({ text: "x", tags: Array.from({ length: 11 }, (_, i) => `t${i}`) }), /at most 10 tags/);
    await assert.rejects(() => store.add({ text: "x".repeat(4001) }), /too long/);
    assert.deepEqual(tokenize("Hello, 世界 foo_bar 42"), ["hello", "世界", "foo_bar", "42"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
