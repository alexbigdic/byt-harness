import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { PermissionGate } from "../permissions.js";
import { ToolRegistry } from "../tools/registry.js";
import { defineTool } from "../tools/types.js";
import { createTempWorkspace } from "../test-helpers.js";
import { Workspace } from "../workspace.js";
import { McpServer } from "./server.js";

const echo = defineTool({
  name: "echo",
  description: "Echo text back",
  readOnly: true,
  parameters: z.object({ text: z.string() }),
  async execute(input) {
    return `echo:${input.text}`;
  },
});

const write = defineTool({
  name: "write_thing",
  description: "Pretend to write",
  readOnly: false,
  parameters: z.object({ value: z.string() }),
  async execute(input) {
    return `wrote:${input.value}`;
  },
});

test("MCP server lists tools and executes a read-only call", async () => {
  const workspace = await createTempWorkspace();
  try {
    const server = new McpServer({
      registry: new ToolRegistry([echo]),
      workspace: new Workspace(workspace.root),
      gate: new PermissionGate({ mode: "read-only" }),
    });
    const init = await server.handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
    assert.equal(init?.result && (init.result as { protocolVersion: string }).protocolVersion, "2024-11-05");
    const list = await server.handle({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    const tools = (list?.result as { tools: Array<{ name: string; inputSchema: unknown }> }).tools;
    assert.equal(tools.length, 1);
    assert.equal(tools[0]?.name, "echo");
    assert.ok(tools[0]?.inputSchema);
    const call = await server.handle({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "echo", arguments: { text: "hi" } },
    });
    const result = call?.result as { content: Array<{ text: string }>; isError: boolean };
    assert.equal(result.isError, false);
    assert.equal(result.content[0]?.text, "echo:hi");
  } finally {
    await workspace.cleanup();
  }
});

test("MCP server enforces the permission gate", async () => {
  const workspace = await createTempWorkspace();
  try {
    const server = new McpServer({
      registry: new ToolRegistry([write]),
      workspace: new Workspace(workspace.root),
      gate: new PermissionGate({ mode: "read-only" }),
    });
    const denied = await server.handle({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "write_thing", arguments: { value: "x" } },
    });
    const result = denied?.result as { isError: boolean; content: Array<{ text: string }> };
    assert.equal(result.isError, true);
    assert.match(result.content[0]?.text ?? "", /Permission denied/);
  } finally {
    await workspace.cleanup();
  }
});
