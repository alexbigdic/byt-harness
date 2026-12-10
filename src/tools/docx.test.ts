import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { extractDocxText } from "../office/docx.js";
import { buildDocx } from "../office/docx-write.js";
import { createTempWorkspace } from "../test-helpers.js";
import { Workspace } from "../workspace.js";
import { writeDocxTool } from "./docx.js";
import type { ToolContext } from "./types.js";

test("builds a DOCX that read_file can parse", () => {
  const data = buildDocx("Quarterly report\nRevenue: 42\n\nNext: hiring");
  assert.equal(
    extractDocxText(data),
    "Quarterly report\nRevenue: 42\nNext: hiring",
  );
});

test("write_docx creates a readable document", async () => {
  const temp = await createTempWorkspace();
  try {
    const ctx: ToolContext = {
      workspace: new Workspace(temp.root),
      signal: new AbortController().signal,
      todos: { items: [] },
    };
    await writeDocxTool.execute({ path: "memo.docx", text: "Hello\nWorld" }, ctx);
    assert.equal(extractDocxText(await readFile(join(temp.root, "memo.docx"))), "Hello\nWorld");
  } finally {
    await temp.cleanup();
  }
});

test("write_docx rejects non-docx paths", async () => {
  const temp = await createTempWorkspace();
  try {
    const ctx: ToolContext = {
      workspace: new Workspace(temp.root),
      signal: new AbortController().signal,
      todos: { items: [] },
    };
    await assert.rejects(
      () => writeDocxTool.execute({ path: "memo.txt", text: "x" }, ctx),
      /requires a \.docx path/,
    );
  } finally {
    await temp.cleanup();
  }
});
