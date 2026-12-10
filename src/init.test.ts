import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { writeInitialConfig } from "./init.js";

test("writes an owner-only initial config", async () => {
  const root = await mkdtemp(join(tmpdir(), "byt-init-"));
  try {
    const path = join(root, "nested", "config.json");
    const result = await writeInitialConfig({
      path,
      baseUrl: "https://example.test/v1",
      model: "test-model",
      env: {},
    });
    assert.equal(result.replaced, false);
    const parsed = JSON.parse(await readFile(path, "utf8"));
    assert.equal(parsed.baseUrl, "https://example.test/v1");
    assert.equal(parsed.model, "test-model");
    assert.equal((await stat(path)).mode & 0o777, 0o600);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("refuses to overwrite unless force is set", async () => {
  const root = await mkdtemp(join(tmpdir(), "byt-init-"));
  try {
    const path = join(root, "config.json");
    await writeFile(path, '{"model":"old"}\n');
    await assert.rejects(() => writeInitialConfig({ path, env: {} }), /already exists/);
    const result = await writeInitialConfig({ path, model: "new", force: true, env: {} });
    assert.equal(result.replaced, true);
    assert.equal(JSON.parse(await readFile(path, "utf8")).model, "new");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
