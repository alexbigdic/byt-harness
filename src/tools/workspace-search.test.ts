import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { createTempWorkspace } from "../test-helpers.js";
import { Workspace } from "../workspace.js";
import { workspaceSearchTool } from "./workspace-search.js";
import type { ToolContext } from "./types.js";

function context(root: string): ToolContext {
  return {
    workspace: new Workspace(root),
    signal: new AbortController().signal,
    todos: { items: [] },
  };
}

test("workspace_search returns ranked snippets with line ranges", async () => {
  const temp = await createTempWorkspace();
  try {
    await writeFile(join(temp.root, "notes.md"), "# Deploy\n\nRollback uses the previous tag.\n");
    await writeFile(join(temp.root, "unrelated.txt"), "lunch menu\n");
    const output = await workspaceSearchTool.execute({ query: "rollback tag" }, context(temp.root));
    assert.match(output, /# 1 match/);
    assert.match(output, /notes\.md:1-3 \(Deploy\)/);
    assert.match(output, /Rollback uses the previous tag/);
  } finally {
    await temp.cleanup();
  }
});

test("workspace_search rejects paths outside the workspace", async () => {
  const temp = await createTempWorkspace();
  try {
    await assert.rejects(
      () => workspaceSearchTool.execute({ query: "x", path: "../outside" }, context(temp.root)),
      /escapes workspace/,
    );
    const empty = await workspaceSearchTool.execute({ query: "zzz-none" }, context(temp.root));
    assert.match(empty, /No matches/);
  } finally {
    await temp.cleanup();
  }
});
