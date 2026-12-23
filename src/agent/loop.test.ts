import assert from "node:assert/strict";
import { access, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { PermissionGate } from "../permissions.js";
import type { StreamEvent } from "../providers/types.js";
import { createTempWorkspace, collectEvents, ScriptedProvider } from "../test-helpers.js";
import { MemoryTrace } from "../trace.js";
import { createDefaultRegistry } from "../tools/index.js";
import { Workspace } from "../workspace.js";
import { runAgent, type AgentEvent, type AgentRunOptions } from "./loop.js";

function options(
  provider: ScriptedProvider,
  root: string,
  overrides: Partial<AgentRunOptions> = {},
): AgentRunOptions {
  return {
    provider,
    model: "test-model",
    systemPrompt: "system",
    userMessage: "do the task",
    registry: createDefaultRegistry(),
    gate: new PermissionGate({ mode: "yolo" }),
    workspace: new Workspace(root),
    ...overrides,
  };
}

function toolCallScript(
  name: string,
  args: string,
  id = "call_1",
): StreamEvent[] {
  return [
    { type: "tool_call_delta", index: 0, id, name, argumentsDelta: args },
    { type: "finish", reason: "tool_calls" },
  ];
}

function finalScript(text: string): StreamEvent[] {
  return [
    { type: "text_delta", text },
    { type: "finish", reason: "stop" },
  ];
}

test("runs a tool call, feeds the result back, and finishes", async () => {
  const temp = await createTempWorkspace();
  try {
    await writeFile(join(temp.root, "a.txt"), "hello world\n");
    const provider = new ScriptedProvider([
      [
        { type: "text_delta", text: "Reading." },
        { type: "tool_call_delta", index: 0, id: "call_1", name: "read_file", argumentsDelta: '{"path":"a' },
        { type: "tool_call_delta", index: 0, argumentsDelta: '.txt"}' },
        { type: "finish", reason: "tool_calls" },
      ],
      finalScript("Done."),
    ]);

    const events = await collectEvents(runAgent(options(provider, temp.root)));

    const result = events.find((event) => event.type === "tool_result");
    assert.ok(result && result.type === "tool_result");
    assert.equal(result.ok, true);
    assert.match(result.content, /hello world/);

    assert.equal(provider.requests.length, 2);
    const secondRequest = provider.requests[1]!;
    const toolMessage = secondRequest.messages.find((message) => message.role === "tool");
    assert.ok(toolMessage);
    assert.equal(toolMessage.tool_call_id, "call_1");
    assert.match(toolMessage.content ?? "", /hello world/);

    const done = events.at(-1);
    assert.ok(done && done.type === "done");
    const finalText = events
      .filter((event): event is Extract<AgentEvent, { type: "text_delta" }> => event.type === "text_delta")
      .map((event) => event.text)
      .join("");
    assert.equal(finalText, "Reading.Done.");
  } finally {
    await temp.cleanup();
  }
});

test("denies modifying tools in read-only mode", async () => {
  const temp = await createTempWorkspace();
  try {
    const provider = new ScriptedProvider([
      toolCallScript("write_file", '{"path":"new.txt","content":"x"}'),
      finalScript("Could not write."),
    ]);

    const events = await collectEvents(
      runAgent(
        options(provider, temp.root, { gate: new PermissionGate({ mode: "read-only" }) }),
      ),
    );

    const result = events.find((event) => event.type === "tool_result");
    assert.ok(result && result.type === "tool_result");
    assert.equal(result.ok, false);
    assert.match(result.content, /permission denied/);
    await assert.rejects(access(join(temp.root, "new.txt")));
  } finally {
    await temp.cleanup();
  }
});

test("reports malformed tool arguments without executing", async () => {
  const temp = await createTempWorkspace();
  try {
    const provider = new ScriptedProvider([
      toolCallScript("read_file", '{"path":'),
      finalScript("Retrying."),
    ]);
    const events = await collectEvents(runAgent(options(provider, temp.root)));
    const result = events.find((event) => event.type === "tool_result");
    assert.ok(result && result.type === "tool_result");
    assert.equal(result.ok, false);
    assert.match(result.content, /Invalid JSON arguments/);
    assert.equal(provider.requests.length, 2);
  } finally {
    await temp.cleanup();
  }
});

test("reports unknown tools", async () => {
  const temp = await createTempWorkspace();
  try {
    const provider = new ScriptedProvider([
      toolCallScript("nope", "{}"),
      finalScript("Retrying."),
    ]);
    const events = await collectEvents(runAgent(options(provider, temp.root)));
    const result = events.find((event) => event.type === "tool_result");
    assert.ok(result && result.type === "tool_result");
    assert.match(result.content, /Unknown tool: nope/);
  } finally {
    await temp.cleanup();
  }
});

test("stops at max turns", async () => {
  const temp = await createTempWorkspace();
  try {
    const provider = new ScriptedProvider([toolCallScript("list_dir", '{"path":"."}')]);
    const events = await collectEvents(runAgent(options(provider, temp.root, { maxTurns: 1 })));
    const error = events.at(-1);
    assert.ok(error && error.type === "error");
    assert.match(error.error.message, /max turns/);
  } finally {
    await temp.cleanup();
  }
});

test("honors an aborted signal before the first turn", async () => {
  const temp = await createTempWorkspace();
  try {
    const controller = new AbortController();
    controller.abort();
    const provider = new ScriptedProvider([finalScript("never")]);
    const events = await collectEvents(
      runAgent(options(provider, temp.root, { signal: controller.signal })),
    );
    const error = events.at(-1);
    assert.ok(error && error.type === "error");
    assert.equal(error.error.name, "AbortError");
    assert.equal(provider.requests.length, 0);
  } finally {
    await temp.cleanup();
  }
});

test("runs multiple read-only tool calls in one turn", async () => {
  const temp = await createTempWorkspace();
  try {
    await writeFile(join(temp.root, "one.txt"), "one\n");
    await writeFile(join(temp.root, "two.txt"), "two\n");
    const provider = new ScriptedProvider([
      [
        { type: "tool_call_delta", index: 0, id: "call_1", name: "read_file", argumentsDelta: '{"path":"one.txt"}' },
        { type: "tool_call_delta", index: 1, id: "call_2", name: "read_file", argumentsDelta: '{"path":"two.txt"}' },
        { type: "finish", reason: "tool_calls" },
      ],
      finalScript("Done."),
    ]);
    const events = await collectEvents(runAgent(options(provider, temp.root)));
    const results = events.filter((event) => event.type === "tool_result");
    assert.equal(results.length, 2);
    assert.match(results[0]!.content, /one/);
    assert.match(results[1]!.content, /two/);
  } finally {
    await temp.cleanup();
  }
});

test("records permission decisions in the trace", async () => {
  const temp = await createTempWorkspace();
  try {
    const provider = new ScriptedProvider([
      toolCallScript("write_file", '{"path":"new.txt","content":"x"}'),
      finalScript("Blocked."),
    ]);
    const trace = new MemoryTrace();
    await collectEvents(
      runAgent(
        options(provider, temp.root, {
          gate: new PermissionGate({ mode: "read-only" }),
          trace,
        }),
      ),
    );
    const decision = trace.events.find((event) => event.type === "tool_decision");
    assert.ok(decision);
    assert.equal(decision.allowed, false);
    assert.equal(decision.source, "mode");
  } finally {
    await temp.cleanup();
  }
});

test("includes prior history and reports every produced message", async () => {
  const temp = await createTempWorkspace();
  try {
    const provider = new ScriptedProvider([finalScript("continued")]);
    const persisted: string[] = [];
    const events = await collectEvents(
      runAgent(
        options(provider, temp.root, {
          history: [
            { role: "user", content: "earlier question" },
            { role: "assistant", content: "earlier answer" },
          ],
          onMessage: (message) => {
            persisted.push(`${message.role}:${message.content ?? ""}`);
          },
        }),
      ),
    );
    assert.equal(events.at(-1)?.type, "done");
    const first = provider.requests[0]!.messages;
    assert.equal(first[1]?.content, "earlier question");
    assert.equal(first[2]?.content, "earlier answer");
    assert.deepEqual(persisted, ["user:do the task", "assistant:continued"]);
  } finally {
    await temp.cleanup();
  }
});

test("compacts a long history before calling the provider", async () => {
  const temp = await createTempWorkspace();
  try {
    const history = Array.from({ length: 40 }, (_, index) => ({
      role: index % 2 === 0 ? "user" as const : "assistant" as const,
      content: `history ${index} ${"x".repeat(240)}`,
    }));
    const provider = new ScriptedProvider([finalScript("done")]);
    const events = await collectEvents(
      runAgent(
        options(provider, temp.root, {
          history,
          contextWindow: 400,
          compactThreshold: 0.5,
        }),
      ),
    );
    const compact = events.find((event) => event.type === "context_compact");
    assert.ok(compact && compact.type === "context_compact");
    assert.ok(compact.afterTokens <= compact.budget);
    assert.ok(provider.requests[0]!.messages.some((message) => message.content?.startsWith("[Compacted history]")));
    assert.equal(events.at(-1)?.type, "done");
  } finally {
    await temp.cleanup();
  }
});

test("survives a 200k-token history under a 200k context window", async () => {
  const temp = await createTempWorkspace();
  try {
    const history = Array.from({ length: 900 }, (_, index) => ({
      role: index % 2 === 0 ? "user" as const : "assistant" as const,
      content: `turn ${index} ${"h".repeat(900)}`,
    }));
    const provider = new ScriptedProvider([finalScript("compressed ok")]);
    const events = await collectEvents(
      runAgent(
        options(provider, temp.root, {
          history,
          contextWindow: 200_000,
          compactThreshold: 0.8,
        }),
      ),
    );
    assert.ok(events.some((event) => event.type === "context_compact"));
    const sent = provider.requests[0]!.messages;
    assert.ok(sent.length < history.length);
    assert.ok(sent.some((message) => message.content?.startsWith("[Compacted history]")));
    assert.equal(events.at(-1)?.type, "done");
  } finally {
    await temp.cleanup();
  }
});

test("spills oversized tool results and reads them back by artifact name", async () => {
  const temp = await createTempWorkspace();
  try {
    const big = "x".repeat(50_000);
    await writeFile(join(temp.root, "big.txt"), big);
    const artifactDir = join(temp.root, "artifacts");
    const provider = new ScriptedProvider([
      toolCallScript("read_file", '{"path":"big.txt"}'),
      toolCallScript("read_tool_output", '{"name":"read_file-call_1.txt"}', "call_2"),
      finalScript("Done."),
    ]);

    const events = await collectEvents(
      runAgent(options(provider, temp.root, { artifactDir })),
    );
    const results = events.filter((event) => event.type === "tool_result");
    assert.equal(results.length, 2);
    assert.match(results[0]!.content, /read_tool_output/);
    assert.match(results[0]!.content, /read_file-call_1\.txt/);
    assert.match(results[1]!.content, /lines 1-1/);
    assert.match(results[1]!.content, /x{100}/);
    await access(join(artifactDir, "read_file-call_1.txt"));
  } finally {
    await temp.cleanup();
  }
});

test("stops before a new turn after the cumulative token budget is reached", async () => {
  const temp = await createTempWorkspace();
  try {
    const provider = new ScriptedProvider([
      [
        { type: "usage", usage: { promptTokens: 9, completionTokens: 1, totalTokens: 10 } },
        { type: "tool_call_delta", index: 0, id: "call_1", name: "list_dir", argumentsDelta: "{}" },
        { type: "finish", reason: "tool_calls" },
      ],
    ]);

    const events = await collectEvents(
      runAgent(options(provider, temp.root, { maxTurns: 3, maxTotalTokens: 5 })),
    );

    assert.equal(provider.requests.length, 1);
    const error = events.find((event) => event.type === "error");
    assert.ok(error && error.type === "error");
    assert.match(error.error.message, /total token budget/);
  } finally {
    await temp.cleanup();
  }
});

test("checkpoints capturing a tool call can be undone", async () => {
  const temp = await createTempWorkspace();
  const storeDir = await createTempWorkspace();
  try {
    const target = join(temp.root, "a.txt");
    await writeFile(target, "before\n");
    const provider = new ScriptedProvider([
      toolCallScript("write_file", JSON.stringify({ path: "a.txt", content: "after\n" })),
      finalScript("Done."),
    ]);
    const checkpoints = new (await import("../checkpoints.js")).CheckpointStore(storeDir.root);
    const events = await collectEvents(runAgent(options(provider, temp.root, { checkpoints })));
    assert.equal(events.at(-1)?.type, "done");
    assert.equal(await readFile(target, "utf8"), "after\n");

    const metas = await checkpoints.list();
    assert.equal(metas.length, 1);
    assert.match(metas[0]!.label, /^write_file /);
    await checkpoints.undo();
    assert.equal(await readFile(target, "utf8"), "before\n");
  } finally {
    await temp.cleanup();
    await storeDir.cleanup();
  }
});

test("hooks can block a tool call and observe its result", async () => {
  const temp = await createTempWorkspace();
  try {
    const { HookRunner } = await import("../hooks.js");
    const hooks = new HookRunner(
      {
        warnings: [],
        sources: [],
        hooks: {
          preToolUse: [
            { matcher: "write_file", command: "echo blocked by policy >&2; exit 2" },
          ],
          postToolUse: [
            { matcher: "read_file", command: 'printf "%s" "$BYT_TOOL_OK" > post-ok.txt' },
          ],
        },
      },
      { workspace: temp.root, signal: new AbortController().signal },
    );
    await writeFile(join(temp.root, "a.txt"), "hello\n");
    const provider = new ScriptedProvider([
      toolCallScript("write_file", JSON.stringify({ path: "a.txt", content: "changed" })),
      toolCallScript("read_file", JSON.stringify({ path: "a.txt" }), "call_2"),
      finalScript("done"),
    ]);
    const events = await collectEvents(runAgent(options(provider, temp.root, { hooks })));
    const results = events.filter((event) => event.type === "tool_result");
    assert.equal(results.length, 2);
    assert.equal(results[0]!.ok, false);
    assert.match(results[0]!.content, /blocked by preToolUse hook: blocked by policy/);
    assert.equal(await readFile(join(temp.root, "a.txt"), "utf8"), "hello\n");
    assert.equal(results[1]!.ok, true);
    assert.equal(await readFile(join(temp.root, "post-ok.txt"), "utf8"), "1");
  } finally {
    await temp.cleanup();
  }
});
