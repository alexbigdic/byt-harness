import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { expandMentions } from "./mentions.js";
import { createTempWorkspace } from "./test-helpers.js";

test("inlines @file references and leaves unknown mentions alone", async () => {
  const temp = await createTempWorkspace();
  try {
    await mkdir(join(temp.root, "src"));
    await writeFile(join(temp.root, "src", "a.ts"), "export const a = 1;\n");
    const result = await expandMentions(
      "Look at @src/a.ts and also user@example.com and @missing.txt",
      { workspace: temp.root },
    );
    assert.deepEqual(result.files, ["src/a.ts"]);
    assert.match(result.text, /<referenced_file path="src\/a.ts">\nexport const a = 1;\n<\/referenced_file>/);
    assert.match(result.text, /user@example\.com/);
    assert.match(result.text, /@missing\.txt/);
    assert.deepEqual(result.warnings, []);
  } finally {
    await temp.cleanup();
  }
});

test("deduplicates mentions and refuses paths outside the workspace", async () => {
  const temp = await createTempWorkspace();
  try {
    await writeFile(join(temp.root, "a.txt"), "alpha\n");
    const result = await expandMentions("@a.txt again @a.txt and @../outside.txt", {
      workspace: temp.root,
    });
    assert.deepEqual(result.files, ["a.txt"]);
    assert.equal(result.text.match(/<referenced_file path=/g)?.length, 1);
    assert.equal(result.warnings.length, 1);
    assert.match(result.warnings[0]!, /escapes workspace/);
  } finally {
    await temp.cleanup();
  }
});

test("enforces file count, size and total budgets", async () => {
  const temp = await createTempWorkspace();
  try {
    await writeFile(join(temp.root, "big.txt"), "x".repeat(200));
    await writeFile(join(temp.root, "small.txt"), "y".repeat(100));
    await writeFile(join(temp.root, "binary.bin"), Buffer.from([104, 0, 105]));
    await mkdir(join(temp.root, "dir"));

    const sized = await expandMentions("@big.txt @small.txt", {
      workspace: temp.root,
      maxFileBytes: 150,
      maxTotalBytes: 150,
    });
    assert.deepEqual(sized.files, ["small.txt"]);
    assert.ok(sized.warnings.some((warning) => warning.includes("big.txt")));

    const counted = await expandMentions("@small.txt @big.txt", {
      workspace: temp.root,
      maxFiles: 1,
      maxTotalBytes: 1000,
    });
    assert.deepEqual(counted.files, ["small.txt"]);
    assert.ok(counted.warnings.some((warning) => warning.includes("limit 1 files")));

    const special = await expandMentions("@binary.bin @dir", { workspace: temp.root });
    assert.deepEqual(special.files, []);
    assert.ok(special.warnings.some((warning) => warning.includes("binary")));
    assert.ok(special.warnings.some((warning) => warning.includes("directory")));
  } finally {
    await temp.cleanup();
  }
});
