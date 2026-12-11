import assert from "node:assert/strict";
import { utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { createTempWorkspace } from "../test-helpers.js";
import { Workspace } from "../workspace.js";
import { readFileTool, writeFileTool } from "./fs.js";
import { clearReadCache, readCacheStats } from "./read-cache.js";
import type { ToolContext } from "./types.js";

function context(root: string): ToolContext {
  return {
    workspace: new Workspace(root),
    signal: new AbortController().signal,
    todos: { items: [] },
  };
}

test("read_file caches pages and invalidates after in-process writes", async () => {
  const temp = await createTempWorkspace();
  clearReadCache();
  try {
    const abs = join(temp.root, "a.txt");
    await writeFile(abs, "one\ntwo\nthree\n");
    const ctx = context(temp.root);

    const first = await readFileTool.execute({ path: "a.txt" }, ctx);
    const second = await readFileTool.execute({ path: "a.txt" }, ctx);
    assert.equal(second, first);
    assert.deepEqual(readCacheStats(), { hits: 1, misses: 1, entries: 1, chars: first.length });

    // A different line window is a different cache entry.
    const window = await readFileTool.execute({ path: "a.txt", offset: 2, limit: 1 }, ctx);
    assert.match(window, /two/);
    assert.equal(readCacheStats().misses, 2);
    await readFileTool.execute({ path: "a.txt", offset: 2, limit: 1 }, ctx);
    assert.equal(readCacheStats().hits, 2);

    // External edits invalidate via mtime/size; in-process writes invalidate explicitly.
    await writeFile(abs, "ONE\nTWO\nTHREE\n");
    await utimes(abs, new Date(), new Date(Date.now() + 2000));
    const changed = await readFileTool.execute({ path: "a.txt" }, ctx);
    assert.match(changed, /ONE/);
    assert.equal(readCacheStats().misses, 3);

    await writeFileTool.execute({ path: "a.txt", content: "final\n" }, ctx);
    const afterWrite = await readFileTool.execute({ path: "a.txt" }, ctx);
    assert.match(afterWrite, /final/);
    assert.equal(readCacheStats().hits, 2);
    assert.equal(readCacheStats().misses, 4);
  } finally {
    clearReadCache();
    await temp.cleanup();
  }
});
