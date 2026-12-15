import { strict as assert } from "node:assert";
import { test } from "node:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ChatMessage } from "./providers/types.js";
import type { LoadedSession } from "./session/store.js";
import {
  analyzeSessions,
  confidenceForCandidate,
  extractToolSequence,
  isSuccessfulSession,
} from "./skills-learning.js";
import {
  approveDraft,
  listDrafts,
  rejectDraft,
  writeGeneratedDraft,
} from "./skills-drafts.js";
import { generateSkillDraft } from "./skills-draft-generator.js";
import { ScriptedProvider, createTempWorkspace } from "./test-helpers.js";

function call(name: string, args: Record<string, unknown>) {
  return {
    id: `${name}-${Math.random()}`,
    type: "function" as const,
    function: { name, arguments: JSON.stringify(args) },
  };
}

function messages(sequence: "read-edit-test" | "read-only"): ChatMessage[] {
  if (sequence === "read-only") {
    return [
      { role: "assistant", content: "", tool_calls: [call("read_file", { path: "a.ts" })] },
      { role: "tool", name: "read_file", content: "const a = 1" },
      { role: "assistant", content: "done" },
    ];
  }
  return [
    { role: "assistant", content: "", tool_calls: [call("read_file", { path: "a.ts" })] },
    { role: "tool", name: "read_file", content: "const a = 1" },
    { role: "assistant", content: "", tool_calls: [call("edit_file", { path: "a.ts" })] },
    { role: "tool", name: "edit_file", content: "updated" },
    { role: "assistant", content: "", tool_calls: [call("run_command", { command: "pnpm test" })] },
    { role: "tool", name: "run_command", content: "tests passed" },
    { role: "assistant", content: "Fixed and tested." },
  ];
}

function session(id: string, sequence: "read-edit-test" | "read-only"): LoadedSession {
  return {
    meta: {
      id,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      workspace: "/workspace",
      model: "test",
      title: "test",
    },
    messages: messages(sequence),
    skippedLines: 0,
  };
}

test("isSuccessfulSession requires a final answer and no obvious tool failure", () => {
  assert.equal(isSuccessfulSession(messages("read-edit-test")), true);
  assert.equal(isSuccessfulSession(messages("read-only")), false);
  assert.equal(
    isSuccessfulSession(
      messages("read-edit-test").map((message) =>
        message.role === "tool" ? { ...message, content: "Error: command failed" } : message,
      ),
    ),
    false,
  );
});

test("extractToolSequence normalizes paths and command names", () => {
  assert.deepEqual(extractToolSequence(messages("read-edit-test")), [
    "read_file:ts",
    "edit_file:ts",
    "run_command:pnpm:test",
  ]);
});

test("analyzeSessions groups repeated successful sequences", () => {
  const analysis = analyzeSessions([
    session("a", "read-edit-test"),
    session("b", "read-edit-test"),
    session("c", "read-only"),
  ]);
  assert.equal(analysis.considered, 3);
  assert.equal(analysis.successful, 2);
  assert.equal(analysis.candidates.length, 1);
  assert.equal(analysis.candidates[0]?.sessions.length, 2);
});

test("drafts can be listed, approved and rejected without overwriting", async () => {
  const workspace = await createTempWorkspace();
  try {
    const raw = `---
name: demo
description: Demo skill
status: draft
source_sessions: [a, b]
confidence: high
---
## Steps
1. Do it.
`;
    await writeGeneratedDraft(workspace.root, raw, "demo");
    const listed = await listDrafts(workspace.root);
    assert.equal(listed.drafts[0]?.name, "demo");
    assert.deepEqual(listed.drafts[0]?.sourceSessions, ["a", "b"]);
    const approved = await approveDraft(workspace.root, "demo");
    assert.match(approved.dir, /\.byt\/skills\/demo$/);
    const active = await readFile(join(workspace.root, ".byt", "skills", "demo", "SKILL.md"), "utf8");
    assert.match(active, /status: active/);
    assert.equal((await listDrafts(workspace.root)).drafts.length, 0);

    await writeGeneratedDraft(
      workspace.root,
      raw.replaceAll("demo", "second").replace("Demo skill", "Second"),
      "second",
    );
    await rejectDraft(workspace.root, "second");
    assert.equal((await listDrafts(workspace.root)).drafts.length, 0);
  } finally {
    await workspace.cleanup();
  }
});

test("generateSkillDraft asks the provider and canonicalizes draft metadata", async () => {
  const provider = new ScriptedProvider([
    [
      {
        type: "text_delta",
        text: `---
name: fix-test
description: Fix a failing test
---
## Steps
1. Reproduce.
2. Fix.
3. Rerun.
`,
      },
    ],
  ]);
  const generated = await generateSkillDraft({
    candidate: analyzeSessions([session("a", "read-edit-test"), session("b", "read-edit-test")])
      .candidates[0]!,
    provider,
    model: "test-model",
  });
  assert.equal(generated.skill.name, "fix-test");
  assert.match(generated.raw, /status: draft/);
  assert.match(generated.raw, /source_sessions: \[a, b\]/);
  assert.equal(provider.requests.length, 1);
});

test("candidate confidence grows with runs and shrinks with dilution", () => {
  assert.equal(confidenceForCandidate(0, 5), 0);
  assert.equal(confidenceForCandidate(2, 2), 0.67);
  assert.equal(confidenceForCandidate(3, 3), 0.75);
  assert.equal(confidenceForCandidate(4, 4), 0.8);
  // Same evidence diluted across more successful sessions scores lower.
  assert.ok(confidenceForCandidate(3, 9) < confidenceForCandidate(3, 3));
  // Never above 1 even with impossible inputs.
  assert.ok(confidenceForCandidate(10, 1) <= 1);
});
