import assert from "node:assert/strict";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { CheckpointStore } from "./checkpoints.js";
import { createTempWorkspace } from "./test-helpers.js";

async function setup() {
  const storeDir = await createTempWorkspace();
  const workspace = await createTempWorkspace();
  const store = new CheckpointStore(storeDir.root);
  return { store, workspace, storeDir };
}

test("undo restores modified files and removes newly created ones", async () => {
  const { store, workspace, storeDir } = await setup();
  try {
    await writeFile(join(workspace.root, "keep.txt"), "original\n");
    const session = await store.begin("write_file call_1", workspace.root);
    await session.capture(join(workspace.root, "keep.txt"));
    await session.capture(join(workspace.root, "new.txt"));
    await writeFile(join(workspace.root, "keep.txt"), "changed\n");
    await writeFile(join(workspace.root, "new.txt"), "created\n");
    const meta = await session.commit();
    assert.ok(meta);

    const result = await store.undo();
    assert.equal(result.id, meta.id);
    assert.deepEqual(result.restored, [join(workspace.root, "keep.txt")]);
    assert.deepEqual(result.removed, [join(workspace.root, "new.txt")]);
    assert.equal(await readFile(join(workspace.root, "keep.txt"), "utf8"), "original\n");
    await assert.rejects(() => stat(join(workspace.root, "new.txt")));
  } finally {
    await workspace.cleanup();
    await storeDir.cleanup();
  }
});

test("lists newest first, undoes one at a time, and resolves prefixes", async () => {
  const { store, workspace, storeDir } = await setup();
  try {
    const path = join(workspace.root, "a.txt");
    await writeFile(path, "v1\n");
    for (const value of ["v2\n", "v3\n"]) {
      const session = await store.begin(`edit ${value.trim()}`, workspace.root);
      await session.capture(path);
      await writeFile(path, value);
      await session.commit();
    }
    const metas = await store.list();
    assert.equal(metas.length, 2);
    assert.equal(metas[0]!.label, "edit v3");
    assert.equal(metas[1]!.label, "edit v2");

    await store.undo(metas[0]!.id.slice(-6));
    assert.equal(await readFile(path, "utf8"), "v2\n");
    await store.undo();
    assert.equal(await readFile(path, "utf8"), "v1\n");
    await assert.rejects(() => store.undo(), /no checkpoints to undo/);
  } finally {
    await workspace.cleanup();
    await storeDir.cleanup();
  }
});

test("empty checkpoints are discarded and large files are skipped", async () => {
  const { store, workspace, storeDir } = await setup();
  try {
    const empty = await store.begin("read only", workspace.root);
    assert.equal(await empty.commit(), undefined);
    assert.equal((await store.list()).length, 0);

    const big = join(workspace.root, "big.bin");
    await writeFile(big, Buffer.alloc(21 * 1024 * 1024, 1));
    const session = await store.begin("write big", workspace.root);
    await session.capture(big);
    await session.commit();
    const result = await store.undo();
    assert.equal(result.skipped.length, 1);
    assert.match(result.skipped[0]!.reason, /too large/);
  } finally {
    await workspace.cleanup();
    await storeDir.cleanup();
  }
});

test("undo refuses to write outside the recorded workspace", async () => {
  const { store, workspace, storeDir } = await setup();
  try {
    const outside = await createTempWorkspace();
    try {
      const victim = join(outside.root, "victim.txt");
      await writeFile(victim, "keep me\n");
      const session = await store.begin("malicious", workspace.root);
      await session.capture(victim);
      await writeFile(victim, "overwritten\n");
      await session.commit();
      const result = await store.undo();
      assert.equal(result.skipped.length, 1);
      assert.match(result.skipped[0]!.reason, /outside/);
      assert.equal(await readFile(victim, "utf8"), "overwritten\n");
    } finally {
      await outside.cleanup();
    }
  } finally {
    await workspace.cleanup();
    await storeDir.cleanup();
  }
});

test("rejects path-like checkpoint ids", async () => {
  const { store, storeDir } = await setup();
  try {
    assert.throws(() => store.dir("../escape"), /invalid checkpoint id/);
    await assert.rejects(() => store.resolve("missing"), /checkpoint not found/);
  } finally {
    await storeDir.cleanup();
  }
});
