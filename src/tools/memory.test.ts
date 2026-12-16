import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { MemoryStore } from "../memory/store.js";
import { Workspace } from "../workspace.js";
import { memoryForgetTool, memorySaveTool, memorySearchTool } from "./memory.js";
import type { ToolContext } from "./types.js";

async function context(): Promise<{ ctx: ToolContext; dir: string }> {
  const dir = await mkdtemp(join(tmpdir(), "byt-memory-tool-"));
  return {
    dir,
    ctx: {
      workspace: new Workspace(dir),
      signal: new AbortController().signal,
      todos: { items: [] },
      memory: new MemoryStore(join(dir, "memory.jsonl")),
    },
  };
}

test("memory tools save, search and forget", async () => {
  const { ctx, dir } = await context();
  try {
    const saved = await memorySaveTool.execute(
      { text: "The release needs user-assisted 2FA", tags: ["release"] },
      ctx,
    );
    const id = /Saved (mem-[a-z0-9-]+)/.exec(saved)![1]!;
    assert.match(await memorySearchTool.execute({ query: "release 2fa" }, ctx), /user-assisted 2FA/);
    assert.match(await memorySearchTool.execute({ query: "nothing-matches" }, ctx), /No memories matched/);
    assert.match(await memoryForgetTool.execute({ id }, ctx), /Forgot mem-/);
    assert.match(await memorySearchTool.execute({ query: "release" }, ctx), /No memories matched/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
