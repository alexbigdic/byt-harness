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

test("CJK bigrams and stemming make partial queries match", async () => {
  const { store, dir } = await tempStore();
  try {
    await store.add({ text: "使用 pnpm 管理依赖，部署前运行测试" });
    await store.add({ text: "Refactoring the parser module" });
    const cjk = await store.search("依赖");
    assert.equal(cjk.length, 1);
    assert.match(cjk[0]!.text, /管理依赖/);
    const stemmed = await store.search("refactor");
    assert.equal(stemmed.length, 1);
    assert.match(stemmed[0]!.text, /Refactoring/);
    assert.deepEqual(tokenize("running tests"), ["run", "test"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("near-duplicate memories merge instead of piling up", async () => {
  const { store, dir } = await tempStore();
  try {
    const first = await store.add({ text: "The deploy pipeline uses GitHub Actions", tags: ["deploy"] });
    const second = await store.add({
      text: "Deploy pipeline uses GitHub Actions for releases",
      tags: ["ci"],
    });
    assert.equal(second.id, first.id);
    assert.equal(second.merged, true);
    assert.deepEqual(second.tags.sort(), ["ci", "deploy"]);
    assert.ok(second.updatedAt);
    assert.equal((await store.list()).length, 1);

    const other = await store.add({
      text: "Deploy pipeline uses GitHub Actions",
      workspace: "/tmp/other",
    });
    assert.notEqual(other.id, first.id, "different workspaces stay separate");
    assert.equal((await store.list()).length, 2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("recent memories outrank older ones with equal relevance", async () => {
  const { store, dir } = await tempStore();
  try {
    const old = {
      id: "mem-old",
      text: "The staging host is staging.example.dev",
      tags: [],
      workspace: null,
      createdAt: "2025-01-01T00:00:00.000Z",
    };
    const recent = { ...old, id: "mem-new", createdAt: "2026-12-01T00:00:00.000Z" };
    await writeFile(store.path, `${JSON.stringify(old)}\n${JSON.stringify(recent)}\n`);
    const hits = await store.search("staging host");
    assert.equal(hits.length, 2);
    assert.equal(hits[0]!.id, "mem-new");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("hybrid search recovers a typo query through vector similarity", async () => {
  const { store, dir } = await tempStore();
  try {
    await store.add({ text: "The deployment pipeline uses GitHub Actions" });
    const hits = await store.search("deploymnt pipelin");
    assert.equal(hits.length, 1);
    assert.match(hits[0]!.text, /deployment pipeline/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a failing embedding backend falls back to lexical search", async () => {
  const dir = await mkdtemp(join(tmpdir(), "byt-memory-"));
  const store = new MemoryStore(join(dir, "memories.jsonl"), {
    name: "broken",
    embed: async () => {
      throw new Error("no backend");
    },
  });
  try {
    await store.add({ text: "caching details for the workspace" });
    const hits = await store.search("caching");
    assert.equal(hits.length, 1);
    assert.equal((await store.search("zzzz-nothing")).length, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
