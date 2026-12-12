import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { exportSessionMarkdown, renderSessionMarkdown } from "./export.js";
import { SessionStore } from "./session/store.js";
import { createTempWorkspace } from "./test-helpers.js";

async function seedStore(root: string): Promise<{ store: SessionStore; id: string }> {
  const store = new SessionStore(root);
  const meta = await store.create({ workspace: "/work", model: "m", title: "Demo session" });
  await store.append(meta.id, { role: "system", content: "secret system prompt" });
  await store.append(meta.id, { role: "user", content: "Hello there" });
  await store.append(meta.id, {
    role: "assistant",
    content: "I will check.",
    tool_calls: [{ id: "c1", type: "function", function: { name: "grep", arguments: '{"pattern":"x"}' } }],
  });
  await store.append(meta.id, { role: "tool", content: "match one", tool_call_id: "c1", name: "grep" });
  await store.append(meta.id, { role: "assistant", content: "Done." });
  return { store, id: meta.id };
}

test("renders a readable Markdown transcript", async () => {
  const temp = await createTempWorkspace();
  try {
    const { store, id } = await seedStore(join(temp.root, "sessions"));
    const loaded = await store.load(id);
    const md = renderSessionMarkdown(loaded.meta, loaded.messages);
    assert.match(md, /^# Demo session/);
    assert.match(md, /- Session: `/);
    assert.match(md, /## You\n\nHello there/);
    assert.match(md, /## byt\n\nI will check\./);
    assert.match(md, /Tool call: `grep`/);
    assert.match(md, /Tool result: `grep`/);
    assert.match(md, /Done\./);
    assert.doesNotMatch(md, /secret system prompt/);
  } finally {
    await temp.cleanup();
  }
});

test("renderSessionMarkdown supports omitting tools and including system", async () => {
  const temp = await createTempWorkspace();
  try {
    const { store, id } = await seedStore(join(temp.root, "sessions"));
    const loaded = await store.load(id);
    const md = renderSessionMarkdown(loaded.meta, loaded.messages, {
      includeTools: false,
      includeSystem: true,
    });
    assert.match(md, /secret system prompt/);
    assert.doesNotMatch(md, /Tool result/);
    assert.doesNotMatch(md, /Tool call/);
  } finally {
    await temp.cleanup();
  }
});

test("exportSessionMarkdown writes a file and refuses to overwrite", async () => {
  const temp = await createTempWorkspace();
  try {
    const { store, id } = await seedStore(join(temp.root, "sessions"));
    const out = join(temp.root, "session.md");
    const result = await exportSessionMarkdown({ store, id }, out);
    assert.equal(result.path, out);
    assert.ok(result.bytes > 0);
    const written = await readFile(out, "utf8");
    assert.match(written, /Hello there/);
    await assert.rejects(() => exportSessionMarkdown({ store, id }, out), /already exists/);
    const overwritten = await exportSessionMarkdown({ store, id, overwrite: true }, out);
    assert.equal(overwritten.path, out);
  } finally {
    await temp.cleanup();
  }
});

test("exportSessionMarkdown rejects a missing session", async () => {
  const temp = await createTempWorkspace();
  try {
    const store = new SessionStore(join(temp.root, "sessions"));
    await assert.rejects(
      () => exportSessionMarkdown({ store, id: "missing" }, join(temp.root, "x.md")),
      /session not found/,
    );
  } finally {
    await temp.cleanup();
  }
});
