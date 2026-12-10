import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { McpClient } from "./client.js";
import { McpManager } from "./manager.js";
import { McpTool } from "./tools.js";
import { ToolRegistry } from "../tools/registry.js";

const SERVER = `
import { createInterface } from "node:readline";
const rl = createInterface({ input: process.stdin });
const send = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
rl.on("line", (line) => {
  if (!line.trim()) return;
  const message = JSON.parse(line);
  if (message.method === "initialize") {
    send({ jsonrpc: "2.0", id: message.id, result: {
      protocolVersion: "2024-11-05",
      capabilities: { tools: {} },
      serverInfo: { name: "fixture", version: "1.0.0" },
    }});
  } else if (message.method === "tools/list") {
    send({ jsonrpc: "2.0", id: message.id, result: { tools: [{
      name: "echo",
      description: "Echo text",
      inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
      annotations: { readOnlyHint: true },
    }] }});
  } else if (message.method === "tools/call") {
    const text = String(message.params.arguments?.text ?? "");
    send({ jsonrpc: "2.0", id: message.id, result: {
      content: [{ type: "text", text: "echo:" + text }],
    }});
  }
});
`;

async function fixture(): Promise<{ root: string; server: string; cleanup(): Promise<void> }> {
  const root = await mkdtemp(join(tmpdir(), "byt-mcp-"));
  const server = join(root, "server.mjs");
  await writeFile(server, SERVER, "utf8");
  return { root, server, cleanup: async () => rm(root, { recursive: true, force: true }) };
}

test("MCP client performs the handshake and calls tools", async () => {
  const f = await fixture();
  const client = new McpClient({ name: "fixture", command: process.execPath, args: [f.server] });
  try {
    await client.start();
    const tools = await client.listTools();
    assert.equal(tools.length, 1);
    assert.equal(tools[0]?.name, "echo");
    const result = await client.callTool("echo", { text: "hi" });
    assert.equal(result.isError, undefined);
    assert.deepEqual(result.content?.[0], { type: "text", text: "echo:hi" });
  } finally {
    await client.close();
    await f.cleanup();
  }
});

test("MCP tools preserve their JSON schema and read-only hint", async () => {
  const f = await fixture();
  const client = new McpClient({ name: "fixture", command: process.execPath, args: [f.server] });
  try {
    await client.start();
    const [definition] = await client.listTools();
    const tool = new McpTool(client, definition!.name, definition!);
    assert.equal(tool.name, "mcp_fixture_echo");
    assert.equal(tool.readOnly, true);
    const registry = new ToolRegistry([tool]);
    const schema = registry.definitions()[0]?.function.parameters as {
      properties?: Record<string, unknown>;
    };
    assert.deepEqual(schema.properties?.text, { type: "string" });
    assert.equal(await tool.execute({ text: "ok" }, { workspace: {} as never, signal: new AbortController().signal, todos: { items: [] } }), "echo:ok");
  } finally {
    await client.close();
    await f.cleanup();
  }
});

test("MCP manager starts, exposes tools, and closes", async () => {
  const f = await fixture();
  try {
    const manager = await McpManager.start([
      { name: "fixture", command: process.execPath, args: [f.server] },
    ]);
    try {
      assert.deepEqual(manager.servers, ["fixture"]);
      assert.equal(manager.tools.length, 1);
      assert.equal(manager.tools[0]?.name, "mcp_fixture_echo");
    } finally {
      await manager.close();
    }
  } finally {
    await f.cleanup();
  }
});
