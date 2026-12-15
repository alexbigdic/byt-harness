import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { createTempWorkspace } from "../test-helpers.js";
import { Workspace } from "../workspace.js";
import { listDirTool } from "./fs.js";
import { globTool, grepTool } from "./search.js";
import type { ToolContext } from "./types.js";

function context(root: string): ToolContext {
  return {
    workspace: new Workspace(root),
    signal: new AbortController().signal,
    todos: { items: [] },
  };
}

test("glob finds matching files and skips ignored directories", async () => {
  const temp = await createTempWorkspace();
  try {
    await mkdir(join(temp.root, "src"), { recursive: true });
    await mkdir(join(temp.root, "node_modules"), { recursive: true });
    await writeFile(join(temp.root, "src", "a.ts"), "export const a = 1;\n");
    await writeFile(join(temp.root, "src", "b.js"), "const b = 2;\n");
    await writeFile(join(temp.root, "node_modules", "x.ts"), "ignored\n");
    const ctx = context(temp.root);

    const scoped = await globTool.execute({ pattern: "**/*.ts", path: "src" }, ctx);
    assert.match(scoped, /src\/a\.ts/);
    assert.doesNotMatch(scoped, /node_modules/);

    const all = await globTool.execute({ pattern: "**/*.ts" }, ctx);
    assert.match(all, /src\/a\.ts/);
    assert.doesNotMatch(all, /node_modules/);
  } finally {
    await temp.cleanup();
  }
});

test("grep finds matches, respects globs, and skips ignored paths", async () => {
  const temp = await createTempWorkspace();
  try {
    await mkdir(join(temp.root, "src"), { recursive: true });
    await mkdir(join(temp.root, "node_modules"), { recursive: true });
    await writeFile(join(temp.root, "src", "a.ts"), "const needle = 1;\n");
    await writeFile(join(temp.root, "src", "b.js"), "// needle\n");
    await writeFile(join(temp.root, "node_modules", "x.ts"), "needle\n");
    const ctx = context(temp.root);

    const all = await grepTool.execute({ pattern: "needle" }, ctx);
    assert.match(all, /src\/a\.ts:1/);
    assert.match(all, /src\/b\.js:1/);
    assert.doesNotMatch(all, /node_modules/);

    const onlyTs = await grepTool.execute({ pattern: "needle", glob: "*.ts" }, ctx);
    assert.match(onlyTs, /src\/a\.ts/);
    assert.doesNotMatch(onlyTs, /b\.js/);

    const insensitive = await grepTool.execute({ pattern: "NEEDLE", ignore_case: true }, ctx);
    assert.match(insensitive, /src\/a\.ts/);
  } finally {
    await temp.cleanup();
  }
});

test("grep reports no matches and rejects invalid regexes", async () => {
  const temp = await createTempWorkspace();
  try {
    await writeFile(join(temp.root, "a.txt"), "hello\n");
    const ctx = context(temp.root);
    assert.match(await grepTool.execute({ pattern: "nope" }, ctx), /No matches/);
    await assert.rejects(
      grepTool.execute({ pattern: "(" }, ctx),
      /Invalid regular expression/,
    );
  } finally {
    await temp.cleanup();
  }
});

test("grep streams through large text files instead of skipping them", async () => {
  const temp = await createTempWorkspace();
  try {
    // MAX_FILE_BYTES is 1 MiB; put the pattern at the end of a larger file.
    const big = Buffer.alloc(1024 * 1024 + 1, 0x20);
    big.write("needle at the end\n", big.length - 20);
    await writeFile(join(temp.root, "big.log"), big);
    const output = await grepTool.execute({ pattern: "needle at the end" }, context(temp.root));
    assert.match(output, /big\.log:1: .*needle at the end/);
    assert.doesNotMatch(output, /skipped/);
  } finally {
    await temp.cleanup();
  }
});

test("grep ignores large binary files", async () => {
  const temp = await createTempWorkspace();
  try {
    const big = Buffer.alloc(1024 * 1024 + 1, 0);
    big.write("needle\n", 0);
    await writeFile(join(temp.root, "big.bin"), big);
    const output = await grepTool.execute({ pattern: "needle" }, context(temp.root));
    assert.match(output, /No matches/);
  } finally {
    await temp.cleanup();
  }
});

test("grep with include_office searches inside a docx", async () => {
  const temp = await createTempWorkspace();
  try {
    const { buildDocx } = await import("../office/docx-write.js");
    await writeFile(join(temp.root, "report.docx"), buildDocx("Confidential budget 42"));
    const ctx = context(temp.root);
    const plain = await grepTool.execute({ pattern: "Confidential" }, ctx);
    assert.match(plain, /No matches/);
    const found = await grepTool.execute({ pattern: "Confidential", include_office: true }, ctx);
    assert.match(found, /report\.docx:1:/);
    assert.match(found, /Confidential budget 42/);
  } finally {
    await temp.cleanup();
  }
});

test("grep with include_office searches every XLSX worksheet", async () => {
  const temp = await createTempWorkspace();
  try {
    const { buildXlsx } = await import("../office/xlsx-write.js");
    const { writeFile } = await import("node:fs/promises");
    const { join } = await import("node:path");
    await writeFile(
      join(temp.root, "book.xlsx"),
      buildXlsx({
        sheets: [
          { sheet: "First", rows: [["Alpha"]] },
          { sheet: "Second", rows: [["HiddenNeedle"]] },
        ],
      }),
    );
    const ctx = {
      workspace: new Workspace(temp.root),
      signal: new AbortController().signal,
      todos: { items: [] },
    };
    const found = await grepTool.execute({ pattern: "HiddenNeedle", include_office: true }, ctx);
    assert.match(found, /HiddenNeedle/);
  } finally {
    await temp.cleanup();
  }
});

test("read-only tools explain missing paths", async () => {
  const temp = await createTempWorkspace();
  try {
    const ctx = context(temp.root);
    await assert.rejects(() => listDirTool.execute({ path: "nope" }, ctx), /Directory not found: nope/);
    await assert.rejects(() => globTool.execute({ pattern: "*.ts", path: "nope" }, ctx), /Directory not found: nope/);
    await assert.rejects(() => grepTool.execute({ pattern: "x", path: "nope" }, ctx), /Path not found: nope/);
  } finally {
    await temp.cleanup();
  }
});

test("grep centers very long matching lines on the match", async () => {
  const temp = await createTempWorkspace();
  try {
    await writeFile(join(temp.root, "min.js"), `${"a".repeat(5000)}NEEDLE${"b".repeat(5000)}\n`);
    const output = await grepTool.execute({ pattern: "NEEDLE" }, context(temp.root));
    assert.match(output, /….*NEEDLE.*…/);
    assert.doesNotMatch(output, /a{400}/);
  } finally {
    await temp.cleanup();
  }
});
