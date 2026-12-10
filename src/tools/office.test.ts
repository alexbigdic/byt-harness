import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { extractXlsxText } from "../office/xlsx.js";
import { buildXlsx } from "../office/xlsx-write.js";
import { createTempWorkspace } from "../test-helpers.js";
import { Workspace } from "../workspace.js";
import { writeXlsxTool } from "./office.js";
import type { ToolContext } from "./types.js";

test("builds an XLSX that read_file can parse", () => {
  const data = buildXlsx({
    sheet: "Scores",
    rows: [
      ["Name", "Score"],
      ["Alice", 42],
      ["Bob", 58],
      ["A & B", null],
    ],
  });
  assert.equal(extractXlsxText(data), "Name\tScore\nAlice\t42\nBob\t58\nA & B");
});

test("write_xlsx creates a readable workbook", async () => {
  const temp = await createTempWorkspace();
  try {
    const ctx: ToolContext = {
      workspace: new Workspace(temp.root),
      signal: new AbortController().signal,
      todos: { items: [] },
    };
    const result = await writeXlsxTool.execute(
      { path: "report.xlsx", sheet: "Q4", rows: [["Item", "Total"], ["A", 3], ["B", 7]] },
      ctx,
    );
    assert.match(result, /Wrote \d+ bytes to report\.xlsx/);
    const text = extractXlsxText(await readFile(join(temp.root, "report.xlsx")));
    assert.equal(text, "Item\tTotal\nA\t3\nB\t7");
  } finally {
    await temp.cleanup();
  }
});

test("write_xlsx rejects non-xlsx paths", async () => {
  const temp = await createTempWorkspace();
  try {
    const ctx: ToolContext = {
      workspace: new Workspace(temp.root),
      signal: new AbortController().signal,
      todos: { items: [] },
    };
    await assert.rejects(
      () => writeXlsxTool.execute({ path: "report.csv", rows: [["x"]] }, ctx),
      /requires a \.xlsx path/,
    );
  } finally {
    await temp.cleanup();
  }
});
