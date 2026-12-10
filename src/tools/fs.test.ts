import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createTempWorkspace } from "../test-helpers.js";
import { Workspace } from "../workspace.js";
import { editFileTool, listDirTool, readFileTool, writeFileTool } from "./fs.js";
import type { ToolContext } from "./types.js";

function context(root: string): ToolContext {
  return {
    workspace: new Workspace(root),
    signal: new AbortController().signal,
    todos: { items: [] },
  };
}

test("read_file returns a header, content, and an offset window", async () => {
  const temp = await createTempWorkspace();
  try {
    await writeFile(join(temp.root, "f.txt"), "l1\nl2\nl3\n");
    const ctx = context(temp.root);

    const all = await readFileTool.execute({ path: "f.txt" }, ctx);
    assert.match(all, /^# f\.txt \(lines 1-3 of 3\)/);
    assert.match(all, /l1\nl2\nl3$/);

    const window = await readFileTool.execute({ path: "f.txt", offset: 2, limit: 1 }, ctx);
    assert.match(window, /lines 2-2 of 3/);
    assert.match(window, /^# .*\nl2\n\[truncated: 1 more lines\]$/);
  } finally {
    await temp.cleanup();
  }
});

test("read_file handles empty and binary files", async () => {
  const temp = await createTempWorkspace();
  try {
    await writeFile(join(temp.root, "empty.txt"), "");
    await writeFile(join(temp.root, "bin.dat"), Buffer.from([104, 0, 105]));
    const ctx = context(temp.root);
    assert.match(await readFileTool.execute({ path: "empty.txt" }, ctx), /\(empty\)/);
    await assert.rejects(
      readFileTool.execute({ path: "bin.dat" }, ctx),
      /appears to be binary/,
    );
  } finally {
    await temp.cleanup();
  }
});

test("read_file refuses paths outside the workspace", async () => {
  const temp = await createTempWorkspace();
  try {
    await assert.rejects(
      readFileTool.execute({ path: "../outside.txt" }, context(temp.root)),
      /escapes workspace/,
    );
  } finally {
    await temp.cleanup();
  }
});

test("write_file creates parents and writes atomically", async () => {
  const temp = await createTempWorkspace();
  try {
    const ctx = context(temp.root);
    const message = await writeFileTool.execute(
      { path: "nested/dir/file.txt", content: "hello" },
      ctx,
    );
    assert.match(message, /Wrote 5 bytes/);
    assert.equal(await readFile(join(temp.root, "nested/dir/file.txt"), "utf8"), "hello");
  } finally {
    await temp.cleanup();
  }
});

test("edit_file requires an exact, unambiguous match", async () => {
  const temp = await createTempWorkspace();
  try {
    await writeFile(join(temp.root, "f.txt"), "x\nx\n");
    const ctx = context(temp.root);

    await assert.rejects(
      editFileTool.execute({ path: "f.txt", old_string: "missing", new_string: "y" }, ctx),
      /not found/,
    );
    await assert.rejects(
      editFileTool.execute({ path: "f.txt", old_string: "x", new_string: "y" }, ctx),
      /occurs 2 times/,
    );

    const replaced = await editFileTool.execute(
      { path: "f.txt", old_string: "x", new_string: "y", replace_all: true },
      ctx,
    );
    assert.match(replaced, /Replaced 2 occurrences/);
    assert.equal(await readFile(join(temp.root, "f.txt"), "utf8"), "y\ny\n");
  } finally {
    await temp.cleanup();
  }
});

test("list_dir lists directories, files, and sizes", async () => {
  const temp = await createTempWorkspace();
  try {
    await mkdir(join(temp.root, "sub"));
    await writeFile(join(temp.root, "a.txt"), "hello");
    const output = await listDirTool.execute({ path: "." }, context(temp.root));
    assert.match(output, /d sub\//);
    assert.match(output, /f a\.txt \(5 bytes\)/);
  } finally {
    await temp.cleanup();
  }
});

test("workspace rejects symlink escapes", async () => {
  const temp = await createTempWorkspace();
  const outside = await mkdtemp(join(tmpdir(), "byt-outside-"));
  try {
    await writeFile(join(outside, "secret.txt"), "secret");
    await symlink(outside, join(temp.root, "link"));
    await assert.rejects(
      readFileTool.execute({ path: "link/secret.txt" }, context(temp.root)),
      /escapes workspace/,
    );
  } finally {
    await temp.cleanup();
    await rm(outside, { recursive: true, force: true });
  }
});
