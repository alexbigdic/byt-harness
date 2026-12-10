import assert from "node:assert/strict";
import { test } from "node:test";
import { createTempWorkspace } from "../test-helpers.js";
import { Workspace } from "../workspace.js";
import { todoWriteTool } from "./todo.js";
import type { ToolContext } from "./types.js";

test("todo_write replaces the session list", async () => {
  const temp = await createTempWorkspace();
  try {
    const ctx: ToolContext = {
      workspace: new Workspace(temp.root),
      signal: new AbortController().signal,
      todos: { items: [] },
    };
    const first = await todoWriteTool.execute(
      {
        todos: [
          { content: "inspect", status: "completed" },
          { content: "fix", status: "in_progress" },
        ],
      },
      ctx,
    );
    assert.match(first, /1\/2 completed/);
    assert.equal(ctx.todos.items.length, 2);

    const cleared = await todoWriteTool.execute({ todos: [] }, ctx);
    assert.match(cleared, /cleared/);
    assert.equal(ctx.todos.items.length, 0);
  } finally {
    await temp.cleanup();
  }
});
