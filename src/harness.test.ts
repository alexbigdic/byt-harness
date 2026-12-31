import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { Harness } from "./harness.js";
import { PermissionGate } from "./permissions.js";
import { SessionStore } from "./session/store.js";
import { collectEvents, createTempWorkspace, ScriptedProvider } from "./test-helpers.js";
import { defineTool, type Tool } from "./tools/types.js";
import { ToolRegistry } from "./tools/registry.js";
import type { ChatRequest, Provider, StreamEvent } from "./providers/types.js";

function echoTool(): Tool {
  return defineTool({
    name: "echo",
    description: "Echo text",
    readOnly: true,
    parameters: z.object({ text: z.string() }),
    async execute({ text }) {
      return text;
    },
  });
}

test("Harness runs a text-only turn", async () => {
  const workspace = await createTempWorkspace();
  try {
    const harness = new Harness({
      provider: new ScriptedProvider([
        [
          { type: "text_delta", text: "hello" },
          { type: "finish", reason: "stop" },
        ],
      ]),
      model: "test-model",
      workspace: workspace.root,
      permission: { mode: "read-only" },
    });
    const result = await harness.run("hi");
    assert.equal(result.ok, true);
    assert.equal(result.text, "hello");
    assert.equal(result.turns, 1);
    assert.equal(result.error, null);
    assert.equal(result.messages.at(-1)?.role, "assistant");
  } finally {
    await workspace.cleanup();
  }
});

test("Harness executes tools and exposes normalized events", async () => {
  const workspace = await createTempWorkspace();
  try {
    const provider = new ScriptedProvider([
      [
        {
          type: "tool_call_delta",
          index: 0,
          id: "call_1",
          name: "echo",
          argumentsDelta: '{"text":"from-tool"}',
        },
        { type: "finish", reason: "tool_calls" },
      ],
      [
        { type: "text_delta", text: "done" },
        { type: "finish", reason: "stop" },
      ],
    ]);
    const harness = new Harness({
      provider,
      model: "test-model",
      workspace: workspace.root,
      registry: [echoTool()],
      permission: { mode: "yolo" },
    });
    const events: string[] = [];
    const result = await harness.run("use the tool", {
      onEvent: (event) => {
        events.push(event.type);
      },
    });
    assert.equal(result.ok, true);
    assert.equal(result.text, "done");
    assert.equal(result.turns, 2);
    assert.ok(events.includes("tool_start"));
    assert.ok(events.includes("tool_decision"));
    assert.ok(events.includes("tool_result"));
    assert.equal(provider.requests.length, 2);
  } finally {
    await workspace.cleanup();
  }
});

test("Harness denies writes by default and reports the tool error", async () => {
  const workspace = await createTempWorkspace();
  try {
    const write = defineTool({
      name: "write",
      description: "Write a file",
      readOnly: false,
      parameters: z.object({ text: z.string() }),
      async execute() {
        return "written";
      },
    });
    const provider = new ScriptedProvider([
      [
        {
          type: "tool_call_delta",
          index: 0,
          id: "call_1",
          name: "write",
          argumentsDelta: '{"text":"x"}',
        },
        { type: "finish", reason: "tool_calls" },
      ],
      [
        { type: "text_delta", text: "stopped" },
        { type: "finish", reason: "stop" },
      ],
    ]);
    const harness = new Harness({
      provider,
      model: "test-model",
      workspace: workspace.root,
      registry: [write],
      permission: { mode: "read-only" },
    });
    const result = await harness.run("write");
    assert.equal(result.ok, true);
    assert.equal(result.text, "stopped");
    assert.equal(provider.requests.length, 2);
    const toolMessages = result.messages.filter((message) => message.role === "tool");
    assert.match(String(toolMessages[0]?.content), /permission denied/);
  } finally {
    await workspace.cleanup();
  }
});

test("Harness persists and resumes a session", async () => {
  const workspace = await createTempWorkspace();
  const sessionDir = await createTempWorkspace();
  try {
    const store = new SessionStore(sessionDir.root);
    const harness = new Harness({
      provider: new ScriptedProvider([
        [
          { type: "text_delta", text: "first" },
          { type: "finish", reason: "stop" },
        ],
        [
          { type: "text_delta", text: "second" },
          { type: "finish", reason: "stop" },
        ],
      ]),
      model: "test-model",
      workspace: workspace.root,
      permission: { mode: "read-only" },
      sessionStore: store,
    });
    const sessionId = await harness.createSession("test session");
    const first = await harness.run("one", { sessionId });
    assert.equal(first.ok, true);
    const second = await harness.run("two", { sessionId });
    assert.equal(second.ok, true);

    const loaded = await store.load(sessionId);
    const texts = loaded.messages.map((message) => `${message.role}:${message.content ?? ""}`);
    assert.ok(texts.includes("user:one"));
    assert.ok(texts.includes("assistant:first"));
    assert.ok(texts.includes("user:two"));
    assert.ok(texts.includes("assistant:second"));
  } finally {
    await workspace.cleanup();
    await sessionDir.cleanup();
  }
});

test("Harness accepts an explicit PermissionGate", async () => {
  const workspace = await createTempWorkspace();
  try {
    const gate = new PermissionGate({ mode: "plan" });
    const harness = new Harness({
      provider: new ScriptedProvider([
        [
          { type: "text_delta", text: "ok" },
          { type: "finish", reason: "stop" },
        ],
      ]),
      model: "test-model",
      workspace: workspace.root,
      permission: gate,
    });
    assert.equal(harness.permissionMode, "plan");
    assert.equal((await harness.run("hi")).ok, true);
  } finally {
    await workspace.cleanup();
  }
});

test("setModel switches the model for later turns", async () => {
  const workspace = await createTempWorkspace();
  try {
    const provider = new ScriptedProvider([
      [{ type: "text_delta", text: "one" }, { type: "finish", reason: "stop" }],
      [{ type: "text_delta", text: "two" }, { type: "finish", reason: "stop" }],
    ]);
    const harness = new Harness({
      provider,
      model: "first-model",
      workspace: workspace.root,
      permission: { mode: "read-only" },
    });
    assert.equal(harness.model, "first-model");
    assert.equal((await harness.run("a")).text, "one");
    harness.setModel(" second-model ");
    assert.equal(harness.model, "second-model");
    assert.equal((await harness.run("b")).text, "two");
    assert.equal(provider.requests[0]!.model, "first-model");
    assert.equal(provider.requests[1]!.model, "second-model");

    assert.throws(() => harness.setModel("  "), /must not be empty/);
    assert.equal(harness.model, "second-model");
    assert.throws(
      () => new Harness({ provider, model: " ", workspace: workspace.root }),
      /must not be empty/,
    );
  } finally {
    await workspace.cleanup();
  }
});

class RecoveringProvider implements Provider {
  readonly name = "recovering";
  readonly requests: ChatRequest[] = [];

  async *stream(request: ChatRequest): AsyncGenerator<StreamEvent, void, void> {
    this.requests.push(request);
    if (this.requests.length === 1) {
      yield {
        type: "tool_call_delta",
        index: 0,
        id: "call_1",
        name: "mutate",
        argumentsDelta: '{"text":"go"}',
      };
      yield { type: "finish", reason: "tool_calls" };
      return;
    }
    if (this.requests.length === 2) throw new Error("connection lost");
    yield { type: "text_delta", text: this.requests.length === 3 ? "recovered" : "next" };
    yield { type: "finish", reason: "stop" };
  }
}

test("Harness keeps an interrupted run resumable without repeating a completed write", async () => {
  const workspace = await createTempWorkspace();
  const sessionDir = await createTempWorkspace();
  try {
    let writes = 0;
    const mutate = defineTool({
      name: "mutate",
      description: "Side effect",
      readOnly: false,
      parameters: z.object({ text: z.string() }),
      async execute() {
        writes += 1;
        return "written";
      },
    });
    const store = new SessionStore(sessionDir.root);
    const provider = new RecoveringProvider();
    const harness = new Harness({
      provider,
      model: "test-model",
      workspace: workspace.root,
      registry: [mutate],
      permission: { mode: "yolo" },
      sessionStore: store,
    });
    const sessionId = await harness.createSession("resumable");

    const first = await harness.run("do the task", { sessionId });
    assert.equal(first.ok, false);
    assert.match(first.error?.message ?? "", /connection lost/);
    assert.equal(writes, 1);

    const interrupted = await store.loadRunState(sessionId);
    assert.ok(interrupted);
    assert.equal(interrupted.status, "interrupted");
    assert.equal(interrupted.prompt, "do the task");
    assert.equal(interrupted.calls.call_1?.status, "completed");
    assert.equal(interrupted.calls.call_1?.result?.content, "written");
    assert.match(interrupted.error ?? "", /connection lost/);

    const events = await collectEvents(harness.resume(sessionId));
    assert.equal(events.at(-1)?.type, "done");
    assert.equal(writes, 1);
    assert.equal(provider.requests.length, 3);
    assert.equal(await store.loadRunState(sessionId), null);
    const tools = provider.requests[2]!.messages.filter((message) => message.role === "tool");
    assert.equal(tools.length, 1);
    assert.equal(tools[0]?.content, "written");
    const loaded = await store.load(sessionId);
    assert.equal(loaded.messages.at(-1)?.content, "recovered");
    assert.equal(
      loaded.messages.filter((message) => message.role === "tool").length,
      1,
    );

    const next = await harness.run("another turn", { sessionId });
    assert.equal(next.ok, true);
    assert.equal(next.text, "next");
    assert.equal(await store.loadRunState(sessionId), null);
  } finally {
    await workspace.cleanup();
    await sessionDir.cleanup();
  }
});

test("Harness resume rejects sessions with no interrupted run", async () => {
  const workspace = await createTempWorkspace();
  const sessionDir = await createTempWorkspace();
  try {
    const store = new SessionStore(sessionDir.root);
    const harness = new Harness({
      provider: new ScriptedProvider([]),
      model: "test-model",
      workspace: workspace.root,
      sessionStore: store,
    });
    const sessionId = await harness.createSession("idle");
    await assert.rejects(() => collectEvents(harness.resume(sessionId)), /no interrupted run/);
    await assert.rejects(() => collectEvents(harness.resume("missing")), /session not found/);
  } finally {
    await workspace.cleanup();
    await sessionDir.cleanup();
  }
});
