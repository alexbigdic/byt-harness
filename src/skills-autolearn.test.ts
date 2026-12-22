import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import { realpath } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { SessionStore } from "./session/store.js";
import { autoLearnSkills, learnedStatePath } from "./skills-autolearn.js";
import { ScriptedProvider, createTempWorkspace } from "./test-helpers.js";

const DRAFT = `---
name: read-edit-test-loop
description: Read a file, edit it and run the tests
---
## Steps
1. Read the target file.
2. Make the smallest edit.
3. Run the tests.
`;

async function seed(workspace: string, sessionsRoot: string, runs = 2): Promise<void> {
  const store = new SessionStore(sessionsRoot);
  for (let index = 0; index < runs; index += 1) {
    const meta = await store.create({ workspace, model: "m", title: `run ${index}` });
    await store.append(meta.id, { role: "user", content: "fix the bug" });
    await store.append(meta.id, {
      role: "assistant",
      content: null,
      tool_calls: [
        { id: `a${index}`, type: "function", function: { name: "read_file", arguments: '{"path":"a.ts"}' } },
      ],
    });
    await store.append(meta.id, { role: "tool", tool_call_id: `a${index}`, content: "const a = 1;" });
    await store.append(meta.id, {
      role: "assistant",
      content: null,
      tool_calls: [
        { id: `b${index}`, type: "function", function: { name: "edit_file", arguments: '{"path":"a.ts"}' } },
      ],
    });
    await store.append(meta.id, { role: "tool", tool_call_id: `b${index}`, content: "Replaced 1 occurrence" });
    await store.append(meta.id, {
      role: "assistant",
      content: null,
      tool_calls: [
        { id: `c${index}`, type: "function", function: { name: "run_command", arguments: '{"command":"pnpm test"}' } },
      ],
    });
    await store.append(meta.id, { role: "tool", tool_call_id: `c${index}`, content: "tests passed" });
    await store.append(meta.id, { role: "assistant", content: "Fixed and verified." });
  }
}

test("auto-learn drafts and approves a repeated workflow above the threshold", async () => {
  const workspace = await createTempWorkspace();
  const sessions = await createTempWorkspace();
  try {
    const root = await realpath(workspace.root);
    await seed(root, sessions.root);
    const provider = new ScriptedProvider([
      [{ type: "text_delta", text: DRAFT }, { type: "finish", reason: "stop" }],
    ]);
    const store = new SessionStore(sessions.root);
    const outcome = await autoLearnSkills({
      workspace: root,
      provider,
      model: "test-model",
      threshold: 0.6,
      sessionStore: store,
    });
    assert.equal(outcome.candidates, 1);
    assert.equal(outcome.eligible, 1);
    assert.equal(outcome.generated.length, 1);
    assert.equal(outcome.generated[0]!.name, "read-edit-test-loop");
    assert.equal(outcome.generated[0]!.approved, true);
    assert.match(
      await readFile(join(root, ".byt", "skills", "read-edit-test-loop", "SKILL.md"), "utf8"),
      /status: active/,
    );
    assert.ok((await stat(learnedStatePath(root))).isFile());

    // The same sequence is not processed twice: no model call, no new draft.
    const second = await autoLearnSkills({
      workspace: root,
      provider: new ScriptedProvider([]),
      model: "test-model",
      threshold: 0.6,
      sessionStore: store,
    });
    assert.equal(second.eligible, 0);
    assert.equal(second.generated.length, 0);
  } finally {
    await workspace.cleanup();
    await sessions.cleanup();
  }
});

test("auto-learn does nothing below the threshold", async () => {
  const workspace = await createTempWorkspace();
  const sessions = await createTempWorkspace();
  try {
    const root = await realpath(workspace.root);
    await seed(root, sessions.root);
    const outcome = await autoLearnSkills({
      workspace: root,
      provider: new ScriptedProvider([]),
      model: "test-model",
      threshold: 0.95,
      sessionStore: new SessionStore(sessions.root),
    });
    assert.equal(outcome.candidates, 1);
    assert.equal(outcome.eligible, 0);
    assert.equal(outcome.generated.length, 0);
  } finally {
    await workspace.cleanup();
    await sessions.cleanup();
  }
});

test("auto-learn skips a workflow whose skill name already exists", async () => {
  const workspace = await createTempWorkspace();
  const sessions = await createTempWorkspace();
  try {
    const root = await realpath(workspace.root);
    await seed(root, sessions.root);
    const { mkdir, writeFile } = await import("node:fs/promises");
    await mkdir(join(root, ".byt", "skills", "read-edit-test-loop"), { recursive: true });
    await writeFile(
      join(root, ".byt", "skills", "read-edit-test-loop", "SKILL.md"),
      "---\nname: read-edit-test-loop\ndescription: existing\n---\nold\n",
    );
    const outcome = await autoLearnSkills({
      workspace: root,
      provider: new ScriptedProvider([
        [{ type: "text_delta", text: DRAFT }, { type: "finish", reason: "stop" }],
      ]),
      model: "test-model",
      threshold: 0.6,
      sessionStore: new SessionStore(sessions.root),
    });
    assert.equal(outcome.generated.length, 0);
    assert.equal(outcome.skipped, 1);
  } finally {
    await workspace.cleanup();
    await sessions.cleanup();
  }
});

test("auto-learn rejects an invalid threshold", async () => {
  const workspace = await createTempWorkspace();
  try {
    await assert.rejects(
      () =>
        autoLearnSkills({
          workspace: workspace.root,
          provider: new ScriptedProvider([]),
          model: "m",
          threshold: 1.5,
        }),
      /between 0 and 1/,
    );
  } finally {
    await workspace.cleanup();
  }
});
