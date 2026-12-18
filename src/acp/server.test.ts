import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { Harness } from "../harness.js";
import { ScriptedProvider } from "../test-helpers.js";
import { createTempWorkspace } from "../test-helpers.js";
import { AcpServer } from "./server.js";

function lines(output: PassThrough): Array<Record<string, any>> {
  let raw = "";
  let chunk: Buffer | null;
  while ((chunk = output.read() as Buffer | null) !== null) raw += chunk.toString("utf8");
  return raw
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, any>);
}

test("serves initialize, session/new and a streamed prompt", async () => {
  const workspace = await createTempWorkspace();
  try {
    const provider = new ScriptedProvider([
      [
        { type: "text_delta", text: "hel" },
        { type: "text_delta", text: "lo" },
        { type: "finish", reason: "stop" },
      ],
      [{ type: "text_delta", text: "again" }, { type: "finish", reason: "stop" }],
    ]);
    const harness = new Harness({
      provider,
      model: "test-model",
      workspace: workspace.root,
      registry: [],
      permission: { mode: "read-only" },
      sessionStore: null,
    });
    const input = new PassThrough();
    const output = new PassThrough();
    const server = new AcpServer({ harness, input, output });

    await server.handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1 } });
    let messages = lines(output);
    assert.equal(messages[0]!.id, 1);
    assert.equal(messages[0]!.result.protocolVersion, 1);
    assert.equal(messages[0]!.result.agentCapabilities.promptCapabilities.image, true);

    await server.handle({ jsonrpc: "2.0", id: 2, method: "session/new", params: { cwd: workspace.root, mcpServers: [] } });
    messages = lines(output);
    const sessionId = messages.at(-1)!.result.sessionId as string;
    assert.match(sessionId, /^acp-/);

    await server.handle({
      jsonrpc: "2.0",
      id: 3,
      method: "session/prompt",
      params: { sessionId, prompt: [{ type: "text", text: "hello" }] },
    });
    messages = lines(output);
    const chunks = messages
      .filter((message) => message.method === "session/update")
      .map((message) => message.params.update)
      .filter((update) => update.sessionUpdate === "agent_message_chunk")
      .map((update) => update.content.text);
    assert.deepEqual(chunks, ["hel", "lo"]);
    assert.deepEqual(messages.at(-1), { jsonrpc: "2.0", id: 3, result: { stopReason: "end_turn" } });

    await server.handle({
      jsonrpc: "2.0",
      id: 4,
      method: "session/prompt",
      params: { sessionId, prompt: [{ type: "text", text: "again" }] },
    });
    const second = provider.requests[1]!;
    assert.ok(second.messages.some((message) => message.content === "hello"));
    assert.ok(second.messages.some((message) => message.content === "hello"));
  } finally {
    await workspace.cleanup();
  }
});

test("reports protocol errors for unknown sessions and methods", async () => {
  const workspace = await createTempWorkspace();
  try {
    const harness = new Harness({
      provider: new ScriptedProvider([]),
      model: "test-model",
      workspace: workspace.root,
      registry: [],
      permission: { mode: "read-only" },
      sessionStore: null,
    });
    const output = new PassThrough();
    const server = new AcpServer({ harness, input: new PassThrough(), output });

    await server.handle({ jsonrpc: "2.0", id: 1, method: "nope" });
    await server.handle({ jsonrpc: "2.0", id: 2, method: "session/prompt", params: { sessionId: "missing", prompt: [{ type: "text", text: "x" }] } });
    await server.handle({ jsonrpc: "2.0", id: 3, method: "session/new" });
    await server.handle({ jsonrpc: "2.0", id: 4, method: "session/prompt", params: { sessionId: "acp-1", prompt: [] } });
    const messages = lines(output);
    assert.equal(messages[0]!.error.code, -32601);
    assert.equal(messages[1]!.error.code, -32602);
    assert.match(messages[3]!.error.message, /must contain text/);
  } finally {
    await workspace.cleanup();
  }
});
