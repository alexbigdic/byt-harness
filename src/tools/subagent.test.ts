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

test("subagent runs parallel tasks concurrently and labels results", async () => {
  const temp = await createTempWorkspace();
  try {
    let running = 0;
    let peak = 0;
    const ctx = {
      workspace: new Workspace(temp.root),
      signal: new AbortController().signal,
      todos: { items: [] },
      runSubagent: async ({ prompt }: { prompt: string }) => {
        running += 1;
        peak = Math.max(peak, running);
        await new Promise((resolve) => setTimeout(resolve, 20));
        running -= 1;
        if (prompt === "fail") throw new Error("child exploded");
        return {
          text: `result for ${prompt}`,
          turns: 1,
          usage: { promptTokens: 3, completionTokens: 1, totalTokens: 4 },
        };
      },
    };
    const output = await subagentTool.execute(
      { tasks: [{ prompt: "first" }, { prompt: "fail" }, { prompt: "second" }] },
      ctx,
    );
    assert.equal(peak, 3);
    assert.match(output, /## Task 1: first\nSubagent finished in 1 turn \(3 in \/ 1 out\):\nresult for first/);
    assert.match(output, /## Task 2: fail\nFailed: child exploded/);
    assert.match(output, /## Task 3: second[\s\S]*result for second/);
    assert.match(output, /2\/3 subagents succeeded/);
  } finally {
    await temp.cleanup();
  }
});

test("subagent rejects ambiguous task lists", async () => {
  const temp = await createTempWorkspace();
  try {
    const ctx = {
      workspace: new Workspace(temp.root),
      signal: new AbortController().signal,
      todos: { items: [] },
    };
    await assert.rejects(
      () => subagentTool.execute({ prompt: "x", tasks: [{ prompt: "a" }, { prompt: "b" }] }, ctx),
      /either prompt or tasks/,
    );
    await assert.rejects(
      () => subagentTool.execute({ tasks: [{ prompt: "only one" }] }, ctx),
      /Invalid input/,
    );
  } finally {
    await temp.cleanup();
  }
});
