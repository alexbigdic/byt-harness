import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { test } from "node:test";
import { SessionStore, shortId } from "./session/store.js";
import { createTempWorkspace } from "./test-helpers.js";

test("byt sessions lists sessions newest-first with a limit", async () => {
  const temp = await createTempWorkspace();
  try {
    const store = new SessionStore(temp.root);
    const older = await store.create({ workspace: process.cwd(), model: "m", title: "Older session" });
    await new Promise((r) => setTimeout(r, 5));
    const newer = await store.create({ workspace: process.cwd(), model: "m", title: "Newer session" });
    const env = { ...process.env, BYT_SESSIONS_DIR: temp.root };
    const result = spawnSync(
      process.execPath,
      ["--import", "tsx", "src/cli.ts", "sessions", "--limit", "1"],
      { cwd: process.cwd(), env, encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Newer session/);
    assert.doesNotMatch(result.stdout, /Older session/);
    assert.ok(result.stdout.includes(shortId(newer.id)));

    const json = spawnSync(
      process.execPath,
      ["--import", "tsx", "src/cli.ts", "sessions", "--json"],
      { cwd: process.cwd(), env, encoding: "utf8" },
    );
    assert.equal(json.status, 0, json.stderr);
    const list = JSON.parse(json.stdout) as Array<{ id: string }>;
    assert.ok(list.length >= 2);
    assert.ok(list.some((s) => s.id === older.id));
  } finally {
    await temp.cleanup();
  }
});

test("byt sessions shows an empty message when none exist", async () => {
  const temp = await createTempWorkspace();
  try {
    const result = spawnSync(
      process.execPath,
      ["--import", "tsx", "src/cli.ts", "sessions"],
      {
        cwd: process.cwd(),
        env: { ...process.env, BYT_SESSIONS_DIR: join(temp.root, "empty") },
        encoding: "utf8",
      },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /No sessions found/);
  } finally {
    await temp.cleanup();
  }
});

test("byt sessions -C matches a symlinked workspace path", async () => {
  const temp = await createTempWorkspace();
  const linkRoot = await createTempWorkspace();
  try {
    const { symlink } = await import("node:fs/promises");
    const link = join(linkRoot.root, "workspace-link");
    await symlink(temp.root, link);
    const store = new SessionStore(join(linkRoot.root, "sessions"));
    const meta = await store.create({ workspace: temp.root, model: "m", title: "Linked session" });
    const env = { ...process.env, BYT_SESSIONS_DIR: store.root };
    const result = spawnSync(
      process.execPath,
      ["--import", "tsx", "src/cli.ts", "sessions", "-C", link, "--json"],
      { cwd: process.cwd(), env, encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr);
    const list = JSON.parse(result.stdout) as Array<{ id: string }>;
    assert.deepEqual(list.map((session) => session.id), [meta.id]);
  } finally {
    await temp.cleanup();
    await linkRoot.cleanup();
  }
});
