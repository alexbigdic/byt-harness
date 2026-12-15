import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { createTempWorkspace } from "../test-helpers.js";
import { Workspace } from "../workspace.js";
import { gitChangeTool, gitInfoTool } from "./git.js";
import type { ToolContext } from "./types.js";

const execFileAsync = promisify(execFile);

async function gitRepo() {
  const temp = await createTempWorkspace();
  await execFileAsync("git", ["init", "-q"], { cwd: temp.root });
  await execFileAsync("git", ["config", "user.email", "test@example.com"], { cwd: temp.root });
  await execFileAsync("git", ["config", "user.name", "Test"], { cwd: temp.root });
  const ctx: ToolContext = {
    workspace: new Workspace(temp.root),
    signal: new AbortController().signal,
    todos: { items: [] },
  };
  return { temp, ctx };
}

test("git_info reports status, log and diff", async () => {
  const { temp, ctx } = await gitRepo();
  try {
    await writeFile(join(temp.root, "a.txt"), "one\n");
    const status = await gitInfoTool.execute({ operation: "status" }, ctx);
    assert.match(status, /No commits yet|main/);
    assert.match(status, /\?\? a\.txt/);

    await gitChangeTool.execute({ operation: "add", paths: ["a.txt"] }, ctx);
    await gitChangeTool.execute({ operation: "commit", message: "add a" }, ctx);

    const log = await gitInfoTool.execute({ operation: "log" }, ctx);
    assert.match(log, /add a/);
    const diff = await gitInfoTool.execute({ operation: "diff" }, ctx);
    assert.match(diff, /exit 0/);
    assert.doesNotMatch(diff, /\+one/);
  } finally {
    await temp.cleanup();
  }
});

test("git_change validates required fields", async () => {
  const { temp, ctx } = await gitRepo();
  try {
    await assert.rejects(() => gitChangeTool.execute({ operation: "add" }, ctx), /requires paths/);
    await assert.rejects(
      () => gitChangeTool.execute({ operation: "commit" }, ctx),
      /requires a message/,
    );
  } finally {
    await temp.cleanup();
  }
});
