import assert from "node:assert/strict";
import { test } from "node:test";
import { createTempWorkspace } from "../test-helpers.js";
import { Workspace } from "../workspace.js";
import { subagentTool } from "./subagent.js";

test("subagent delegates and formats the child result", async () => {
  const temp = await createTempWorkspace();
  try {
    const ctx = {
      workspace: new Workspace(temp.root),
      signal: new AbortController().signal,
      todos: { items: [] },
      runSubagent: async (request: { prompt: string; maxTurns?: number }) => {
        assert.equal(request.prompt, "inspect the parser");
        assert.equal(request.maxTurns, 4);
        return {
          text: "parser looks fine",
          turns: 2,
          usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
        };
      },
    };
    const output = await subagentTool.execute({ prompt: "inspect the parser", max_turns: 4 }, ctx);
    assert.match(output, /2 turns/);
    assert.match(output, /10 in \/ 5 out/);
    assert.match(output, /parser looks fine/);
  } finally {
    await temp.cleanup();
  }
});

test("subagent fails clearly when no child runner is configured", async () => {
  const temp = await createTempWorkspace();
  try {
    const ctx = {
      workspace: new Workspace(temp.root),
      signal: new AbortController().signal,
      todos: { items: [] },
    };
    await assert.rejects(
      subagentTool.execute({ prompt: "do work" }, ctx),
      /Subagent support is not configured/,
    );
  } finally {
    await temp.cleanup();
  }
});
