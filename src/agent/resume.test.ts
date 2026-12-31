import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { PermissionGate } from "../permissions.js";
import type { ChatMessage, ToolCall } from "../providers/types.js";
import {
  collectEvents,
  createTempWorkspace,
  ScriptedProvider,
} from "../test-helpers.js";
import { defineTool, type Tool } from "../tools/types.js";
import { ToolRegistry } from "../tools/registry.js";
import { Workspace } from "../workspace.js";
import { runAgent, type AgentResumeInput, type AgentRunOptions } from "./loop.js";

function probeTool(name: string, readOnly: boolean, onRun: () => void): Tool {
  return defineTool({
    name,
    description: "Probe",
    readOnly,
    parameters: z.object({ text: z.string() }),
    async execute() {
      onRun();
      return `${name}-result`;
    },
  });
}

function toolCall(id: string, name: string): ToolCall {
  return {
    id,
    type: "function",
    function: { name, arguments: '{"text":"go"}' },
  };
}

function finalScript(text: string) {
  return [
    { type: "text_delta" as const, text },
    { type: "finish" as const, reason: "stop" },
  ];
}

function runOptions(
  provider: ScriptedProvider,
  root: string,
  registry: ToolRegistry,
  resume: AgentResumeInput,
  extra: Partial<AgentRunOptions> = {},
): AgentRunOptions {
  return {
    provider,
    model: "test-model",
    systemPrompt: "system",
    userMessage: "unused on resume",
    registry,
    gate: new PermissionGate({ mode: "yolo" }),
    workspace: new Workspace(root),
    resume,
    ...extra,
  };
}

test("resume replays a completed side-effecting result without executing it again", async () => {
  const temp = await createTempWorkspace();
  try {
    let runs = 0;
    const registry = new ToolRegistry([
      probeTool("mutate", false, () => {
        runs += 1;
      }),
    ]);
    const call = toolCall("call_1", "mutate");
    const provider = new ScriptedProvider([finalScript("Finished.")]);
    const produced: ChatMessage[] = [];
    const events = await collectEvents(
      runAgent(
        runOptions(provider, temp.root, registry, {
          messages: [{ role: "user", content: "do the task" }, { role: "assistant", content: null, tool_calls: [call] }],
          totalTokens: 7,
          turns: 1,
          calls: {
            call_1: { name: "mutate", status: "completed", result: { ok: true, content: "cached-result" } },
          },
        }, { onMessage: (message) => { produced.push(message); } }),
      ),
    );

    assert.equal(runs, 0);
    assert.equal(provider.requests.length, 1);
    assert.equal(events.some((event) => event.type === "tool_start"), false);
    const result = events.find((event) => event.type === "tool_result");
    assert.ok(result && result.type === "tool_result");
    assert.equal(result.content, "cached-result");
    assert.equal(produced[0]?.role, "tool");
    assert.equal(produced[0]?.content, "cached-result");
    assert.equal(events.at(-1)?.type, "done");
  } finally {
    await temp.cleanup();
  }
});

test("resume refuses to retry a side-effecting call whose outcome is unknown", async () => {
  const temp = await createTempWorkspace();
  try {
    let runs = 0;
    const registry = new ToolRegistry([
      probeTool("mutate", false, () => {
        runs += 1;
      }),
    ]);
    const provider = new ScriptedProvider([finalScript("I will check the workspace.")]);
    const events = await collectEvents(
      runAgent(
        runOptions(provider, temp.root, registry, {
          messages: [
            { role: "user", content: "do the task" },
            { role: "assistant", content: null, tool_calls: [toolCall("call_1", "mutate")] },
          ],
          totalTokens: 0,
          turns: 1,
          calls: { call_1: { name: "mutate", status: "started" } },
        }),
      ),
    );

    assert.equal(runs, 0);
    const result = events.find((event) => event.type === "tool_result");
    assert.ok(result && result.type === "tool_result");
    assert.equal(result.ok, false);
    assert.match(result.content, /was already running when the previous run was interrupted/);
    assert.match(result.content, /was not retried automatically/);
    assert.match(String(provider.requests[0]?.messages.at(-1)?.content), /was not retried automatically/);
    assert.equal(events.at(-1)?.type, "done");
  } finally {
    await temp.cleanup();
  }
});

test("resume may rerun a read-only call that was in flight", async () => {
  const temp = await createTempWorkspace();
  try {
    let runs = 0;
    const registry = new ToolRegistry([
      probeTool("inspect", true, () => {
        runs += 1;
      }),
    ]);
    const provider = new ScriptedProvider([finalScript("Done.")]);
    const events = await collectEvents(
      runAgent(
        runOptions(provider, temp.root, registry, {
          messages: [
            { role: "user", content: "do the task" },
            { role: "assistant", content: null, tool_calls: [toolCall("call_1", "inspect")] },
          ],
          totalTokens: 0,
          turns: 1,
          calls: { call_1: { name: "inspect", status: "started" } },
        }),
      ),
    );

    assert.equal(runs, 1);
    assert.equal(events.filter((event) => event.type === "tool_start").length, 1);
    const result = events.find((event) => event.type === "tool_result");
    assert.ok(result && result.type === "tool_result");
    assert.equal(result.content, "inspect-result");
    assert.equal(events.at(-1)?.type, "done");
  } finally {
    await temp.cleanup();
  }
});

test("resume completes without a provider call when the final assistant answer was persisted", async () => {
  const temp = await createTempWorkspace();
  try {
    const provider = new ScriptedProvider([]);
    const events = await collectEvents(
      runAgent(
        runOptions(provider, temp.root, new ToolRegistry([]), {
          messages: [
            { role: "user", content: "say hi" },
            { role: "assistant", content: "hi" },
          ],
          totalTokens: 12,
          turns: 1,
          calls: {},
        }),
      ),
    );
    assert.equal(provider.requests.length, 0);
    const done = events.at(-1);
    assert.ok(done && done.type === "done");
    assert.equal(done.messages.at(-1)?.content, "hi");
  } finally {
    await temp.cleanup();
  }
});

test("a call is not executed when the run journal cannot record its start", async () => {
  const temp = await createTempWorkspace();
  try {
    let runs = 0;
    const registry = new ToolRegistry([
      probeTool("mutate", false, () => {
        runs += 1;
      }),
    ]);
    const provider = new ScriptedProvider([
      [
        { type: "tool_call_delta", index: 0, id: "call_1", name: "mutate", argumentsDelta: '{"text":"go"}' },
        { type: "finish", reason: "tool_calls" },
      ],
    ]);
    const events = await collectEvents(
      runAgent({
        ...runOptions(provider, temp.root, registry, {
          messages: [],
          totalTokens: 0,
          turns: 0,
          calls: {},
        }),
        resume: undefined,
        journal: {
          onCallStart() {
            throw new Error("disk is read-only");
          },
        },
      }),
    );
    assert.equal(runs, 0);
    const error = events.find((event) => event.type === "error");
    assert.ok(error && error.type === "error");
    assert.match(error.error.message, /disk is read-only/);
    assert.equal(events.at(-1)?.type, "error");
  } finally {
    await temp.cleanup();
  }
});
