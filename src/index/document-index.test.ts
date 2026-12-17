import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { createTempWorkspace } from "../test-helpers.js";
import { DocumentIndex } from "./document-index.js";

test("ranks chunks and keeps path and heading metadata", async () => {
  const temp = await createTempWorkspace();
  try {
    await mkdir(join(temp.root, "src"));
    await mkdir(join(temp.root, "docs"));
    await mkdir(join(temp.root, "node_modules", "pkg"), { recursive: true });
    await writeFile(join(temp.root, "src", "auth.ts"), "export function login(token) {\n  return verifyToken(token);\n}\n");
    await writeFile(join(temp.root, "src", "ui.ts"), "export const button = () => 'press me';\n");
    await writeFile(join(temp.root, "docs", "guide.md"), "# Authentication\n\nUse a token to log in.\n\n## Billing\n\nInvoices are monthly.\n");
    await writeFile(join(temp.root, "node_modules", "pkg", "secret.js"), "authentication token");

    const index = new DocumentIndex({ root: temp.root, chunkLines: 5 });
    const hits = await index.search("authentication token");
    assert.ok(hits.length >= 2);
    assert.equal(hits[0]!.path, "docs/guide.md");
    assert.equal(hits[0]!.heading, "Authentication");
    assert.ok(hits.some((hit) => hit.path === "src/auth.ts"));
    assert.ok(!hits.some((hit) => hit.path.includes("node_modules")));

    const scoped = await index.search("token", { path: "src" });
    assert.ok(scoped.length >= 1);
    assert.ok(scoped.every((hit) => hit.path.startsWith("src/")));
    assert.deepEqual(index.stats()?.files, 3);
  } finally {
    await temp.cleanup();
  }
});

test("returns no hits for an unknown query and caches the build", async () => {
  const temp = await createTempWorkspace();
  try {
    await writeFile(join(temp.root, "a.md"), "# Title\n\nSome content about widgets.\n");
    const index = new DocumentIndex({ root: temp.root });
    const first = await index.build();
    const second = await index.build();
    assert.equal(first, second);
    assert.deepEqual(await index.search("nonexistentterm"), []);
    assert.equal((await index.search("widgets")).length, 1);
  } finally {
    await temp.cleanup();
  }
});
