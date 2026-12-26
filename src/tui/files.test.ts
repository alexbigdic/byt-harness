import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { createTempWorkspace } from "../test-helpers.js";
import {
  completeMention,
  insertFileMention,
  listWorkspaceFiles,
  mentionAt,
  rankFiles,
} from "./files.js";

test("finds the mention at the cursor only at word starts", () => {
  assert.deepEqual(mentionAt("@src/a", 6), { start: 0, query: "src/a" });
  assert.deepEqual(mentionAt("see @src/ha.ts and more", 11), { start: 4, query: "src/ha" });
  assert.deepEqual(mentionAt("@", 1), { start: 0, query: "" });
  assert.equal(mentionAt("user@example.com", 12), undefined);
  assert.equal(mentionAt("hello", 5), undefined);
  // Cursor before the token end only sees text up to the cursor.
  assert.deepEqual(mentionAt("@abc def", 3), { start: 0, query: "ab" });
});

test("ranks prefix, basename and subsequence matches", () => {
  const files = [
    "src/agent/loop.ts",
    "src/harness.ts",
    "src/server/app.ts",
    "docs/harness-guide.md",
    "test/harness.test.ts",
  ];
  assert.deepEqual(rankFiles(files, "src/ha"), ["src/harness.ts"]);
  assert.deepEqual(rankFiles(files, "harn", 2), ["src/harness.ts", "test/harness.test.ts"]);
  assert.deepEqual(rankFiles(files, "srvapp"), ["src/server/app.ts"]);
  assert.deepEqual(rankFiles(files, "", 2), ["docs/harness-guide.md", "src/agent/loop.ts"]);
  assert.deepEqual(rankFiles(files, "zzz"), []);
});

test("completes a mention in place", () => {
  assert.deepEqual(completeMention("check @har now", 10, "src/harness.ts"), {
    input: "check @src/harness.ts now",
    cursor: 21,
  });
  assert.deepEqual(completeMention("no mention", 10, "x.ts"), { input: "no mention", cursor: 10 });
});

test("inserts or completes a picked file mention with word spacing", () => {
  assert.deepEqual(insertFileMention("", 0, "src/a.ts"), {
    input: "@src/a.ts",
    cursor: 9,
  });
  assert.deepEqual(insertFileMention("explain ", 8, "src/a.ts"), {
    input: "explain @src/a.ts",
    cursor: 17,
  });
  assert.deepEqual(insertFileMention("explainmore", 7, "src/a.ts"), {
    input: "explain @src/a.ts more",
    cursor: 18,
  });
  assert.deepEqual(insertFileMention("check @har now", 10, "src/harness.ts"), {
    input: "check @src/harness.ts now",
    cursor: 21,
  });
  // Inserting into the middle keeps surrounding text as separate words.
  assert.deepEqual(insertFileMention("ab", 1, "x.ts"), {
    input: "a @x.ts b",
    cursor: 8,
  });
});

test("lists workspace files while ignoring heavy directories", async () => {
  const temp = await createTempWorkspace();
  try {
    await mkdir(join(temp.root, "src"));
    await mkdir(join(temp.root, "node_modules", "pkg"), { recursive: true });
    await writeFile(join(temp.root, "src", "a.ts"), "a");
    await writeFile(join(temp.root, "b.md"), "b");
    await writeFile(join(temp.root, "node_modules", "pkg", "index.js"), "x");
    assert.deepEqual(await listWorkspaceFiles(temp.root), ["b.md", "src/a.ts"]);
    assert.deepEqual(await listWorkspaceFiles(temp.root, { limit: 1 }), ["b.md"]);
  } finally {
    await temp.cleanup();
  }
});
