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

test("write_file preview shows a line diff", async () => {
  const temp = await createTempWorkspace();
  try {
    await writeFile(join(temp.root, "a.txt"), "one\ntwo\nthree\n", "utf8");
    const workspace = new Workspace(temp.root);
    const preview = await writeFileTool.preview?.({ path: "a.txt", content: "one\nTWO\nthree\n" }, workspace);
    assert.ok(preview);
    assert.match(preview, /^-two$/m);
    assert.match(preview, /^\+TWO$/m);
  } finally {
    await temp.cleanup();
  }
});

test("edit_file preview reports the changed line and match count", async () => {
  const temp = await createTempWorkspace();
  try {
    await writeFile(join(temp.root, "a.txt"), "const a = 1;\n", "utf8");
    const workspace = new Workspace(temp.root);
    const preview = await editFileTool.preview?.(
      { path: "a.txt", old_string: "a = 1", new_string: "a = 2" },
      workspace,
    );
    assert.ok(preview);
    assert.match(preview, /1 match/);
    assert.match(preview, /-const a = 1;/);
    assert.match(preview, /\+const a = 2;/);

    const missing = await editFileTool.preview?.(
      { path: "a.txt", old_string: "nope", new_string: "x" },
      workspace,
    );
    assert.match(missing ?? "", /not found/);
  } finally {
    await temp.cleanup();
  }
});

test("edit_file applies a batch of edits atomically", async () => {
  const temp = await createTempWorkspace();
  try {
    await writeFile(join(temp.root, "f.txt"), "alpha\nbeta\ngamma\n", "utf8");
    const ctx = context(temp.root);
    const result = await editFileTool.execute(
      {
        path: "f.txt",
        edits: [
          { old_string: "alpha", new_string: "ALPHA" },
          { old_string: "gamma", new_string: "GAMMA" },
        ],
      },
      ctx,
    );
    assert.match(result, /Replaced 2 occurrences/);
    assert.equal(await readFile(join(temp.root, "f.txt"), "utf8"), "ALPHA\nbeta\nGAMMA\n");
  } finally {
    await temp.cleanup();
  }
});

test("edit_file batch aborts with no write when one edit fails", async () => {
  const temp = await createTempWorkspace();
  try {
    await writeFile(join(temp.root, "f.txt"), "alpha\nbeta\n", "utf8");
    const ctx = context(temp.root);
    await assert.rejects(
      () =>
        editFileTool.execute(
          {
            path: "f.txt",
            edits: [
              { old_string: "alpha", new_string: "ALPHA" },
              { old_string: "MISSING", new_string: "x" },
            ],
          },
          ctx,
        ),
      /edits\[1\].*not found/,
    );
    assert.equal(await readFile(join(temp.root, "f.txt"), "utf8"), "alpha\nbeta\n");
  } finally {
    await temp.cleanup();
  }
});

test("read_file surfaces sheet names in the header for multi-sheet xlsx", async () => {
  const temp = await createTempWorkspace();
  try {
    const { buildXlsx } = await import("../office/xlsx-write.js");
    const data = buildXlsx({
      sheets: [
        { sheet: "Summary", rows: [["Total", 3]] },
        { sheet: "Details", rows: [["Item", "Qty"], ["A", 3]] },
      ],
    });
    await writeFile(join(temp.root, "book.xlsx"), data);
    const out = await readFileTool.execute({ path: "book.xlsx" }, context(temp.root));
    assert.match(out, /book\.xlsx/);
    assert.match(out, /sheet "Summary" of 2: Summary, Details/);
    assert.match(out, /Total\t3/);
  } finally {
    await temp.cleanup();
  }
});

test("edit_file suggests the closest matching lines when old_string is missing", async () => {
  const temp = await createTempWorkspace();
  try {
    await writeFile(
      join(temp.root, "a.js"),
      "function add(a, b) {\n  return a + b;\n}\n",
    );
    const ctx = context(temp.root);
    await assert.rejects(
      editFileTool.execute(
        { path: "a.js", old_string: "function add(a,b) {\n  return a + b;\n}", new_string: "x" },
        ctx,
      ),
      /Closest match at lines 1-3:\n  function add\(a, b\) \{/,
    );
    // Nothing is written when the suggestion is produced.
    assert.equal(
      await readFile(join(temp.root, "a.js"), "utf8"),
      "function add(a, b) {\n  return a + b;\n}\n",
    );
  } finally {
    await temp.cleanup();
  }
});

test("edit_file omits the suggestion when nothing is similar", async () => {
  const temp = await createTempWorkspace();
  try {
    await writeFile(join(temp.root, "a.txt"), "alpha\nbeta\n");
    await assert.rejects(
      editFileTool.execute(
        { path: "a.txt", old_string: "completely different content", new_string: "x" },
        context(temp.root),
      ),
      (error: Error) => /not found/.test(error.message) && !/Closest match/.test(error.message),
    );
  } finally {
    await temp.cleanup();
  }
});

test("edit_file accepts JSON-stringified edits", async () => {
  const temp = await createTempWorkspace();
  try {
    await writeFile(join(temp.root, "a.txt"), "one\ntwo\n");
    const ctx = context(temp.root);
    const result = await editFileTool.execute(
      {
        path: "a.txt",
        edits: JSON.stringify([
          { old_string: "one", new_string: "1" },
          { old_string: "two", new_string: "2" },
        ]),
      },
      ctx,
    );
    assert.match(result, /2 occurrences/);
    assert.equal(await readFile(join(temp.root, "a.txt"), "utf8"), "1\n2\n");
  } finally {
    await temp.cleanup();
  }
});

test("read_file and edit_file explain missing files and directories", async () => {
  const temp = await createTempWorkspace();
  try {
    await mkdir(join(temp.root, "sub"));
    const ctx = context(temp.root);
    await assert.rejects(
      readFileTool.execute({ path: "missing.txt" }, ctx),
      /File not found: missing\.txt/,
    );
    await assert.rejects(
      readFileTool.execute({ path: "sub" }, ctx),
      /Not a file: sub \(use list_dir for directories\)/,
    );
    await assert.rejects(
      editFileTool.execute({ path: "missing.txt", old_string: "a", new_string: "b" }, ctx),
      /File not found: missing\.txt/,
    );
  } finally {
    await temp.cleanup();
  }
});

test("edit_file matches LF edits in CRLF files and keeps CRLF", async () => {
  const temp = await createTempWorkspace();
  try {
    await writeFile(join(temp.root, "win.txt"), "alpha\r\nbeta\r\n");
    const result = await editFileTool.execute(
      { path: "win.txt", old_string: "alpha\nbeta", new_string: "one\ntwo" },
      context(temp.root),
    );
    assert.match(result, /1 occurrence/);
    assert.equal(await readFile(join(temp.root, "win.txt"), "utf8"), "one\r\ntwo\r\n");
  } finally {
    await temp.cleanup();
  }
});

test("read_file windows through files larger than the in-memory limit", async () => {
  const temp = await createTempWorkspace();
  try {
    const lines = Array.from({ length: 120_000 }, (_, index) => `row ${index + 1} ${"x".repeat(20)}`);
    const big = join(temp.root, "big.log");
    await writeFile(big, `${lines.join("\n")}\n`);
    const ctx = context(temp.root);

    const window = await readFileTool.execute({ path: "big.log", offset: 100_000, limit: 3 }, ctx);
    assert.match(window, /large file/);
    assert.match(window, /lines 100000-100002/);
    assert.match(window, /row 100000 /);
    assert.match(window, /row 100002 /);
    assert.match(window, /more lines follow: read with offset 100003/);
    assert.doesNotMatch(window, /row 100003 /);

    const tail = await readFileTool.execute({ path: "big.log", offset: 119_999, limit: 10 }, ctx);
    assert.match(tail, /row 120000 /);
    assert.match(tail, /to end/);
  } finally {
    await temp.cleanup();
  }
});

test("read_file rejects a large binary file", async () => {
  const temp = await createTempWorkspace();
  try {
    const data = Buffer.alloc(3 * 1024 * 1024, 104);
    data[1000] = 0;
    await writeFile(join(temp.root, "big.bin"), data);
    await assert.rejects(
      readFileTool.execute({ path: "big.bin" }, context(temp.root)),
      /appears to be binary/,
    );
  } finally {
    await temp.cleanup();
  }
});
