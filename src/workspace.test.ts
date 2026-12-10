import assert from "node:assert/strict";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";
import { Workspace } from "./workspace.js";

test("rejects lexical escapes, absolute escapes, and symlink escapes", () => {
  const root = mkdtempSync(join(tmpdir(), "byt-jail-"));
  const outside = mkdtempSync(join(tmpdir(), "byt-outside-"));
  try {
    writeFileSync(join(root, "inside.txt"), "ok");
    writeFileSync(join(outside, "secret.txt"), "secret");
    symlinkSync(outside, join(root, "link"), "dir");
    const workspace = new Workspace(root);

    assert.equal(workspace.resolve("inside.txt"), join(workspace.root, "inside.txt"));
    assert.throws(
      () => workspace.resolve(`../${basename(outside)}/secret.txt`),
      /Path escapes workspace/,
    );
    assert.throws(() => workspace.resolve(join(outside, "secret.txt")), /Path escapes workspace/);
    assert.throws(() => workspace.resolve("link/secret.txt"), /symlink/);
    assert.throws(() => workspace.resolve("inside\0.txt"), /NUL/);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});
