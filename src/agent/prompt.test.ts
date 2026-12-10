import assert from "node:assert/strict";
import { rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { createTempWorkspace } from "../test-helpers.js";
import { buildSystemPrompt, loadProjectInstructions } from "./prompt.js";

test("loads AGENTS.md project instructions", async () => {
  const temp = await createTempWorkspace();
  try {
    await writeFile(join(temp.root, "AGENTS.md"), "Use pnpm, never npm.\nRun tests before finishing.");
    const instructions = loadProjectInstructions(temp.root);
    assert.equal(instructions?.file, "AGENTS.md");
    assert.match(instructions!.content, /Use pnpm/);
    assert.match(buildSystemPrompt({ workspace: temp.root, mode: "yolo" }), /Project instructions \(AGENTS\.md\)/);
  } finally {
    await temp.cleanup();
  }
});

test("does not follow project instruction symlinks outside the workspace", async () => {
  const temp = await createTempWorkspace();
  try {
    const outside = join(temp.root, "..", `byt-outside-${process.pid}.md`);
    await writeFile(outside, "SECRET");
    await symlink(outside, join(temp.root, "AGENTS.md"));
    assert.equal(loadProjectInstructions(temp.root), undefined);
    await rm(outside, { force: true });
  } finally {
    await temp.cleanup();
  }
});

test("omits project instructions when no instruction file exists", async () => {
  const temp = await createTempWorkspace();
  try {
    assert.equal(loadProjectInstructions(temp.root), undefined);
    assert.doesNotMatch(buildSystemPrompt({ workspace: temp.root, mode: "plan" }), /Project instructions/);
  } finally {
    await temp.cleanup();
  }
});
