import { createInterface } from "node:readline";
import { z } from "zod";
import { PermissionGate } from "../permissions.js";
import type { Tool, ToolContext, TodoStore } from "../tools/types.js";
import type { ToolRegistry } from "../tools/registry.js";
import { Workspace } from "../workspace.js";
import { MCP_PROTOCOL_VERSION } from "./client.js";
import { readVersion } from "../version.js";

export interface McpServerOptions {
  registry: ToolRegistry;
  workspace: Workspace;
  gate: PermissionGate;
  /** Server name reported during initialize. */
  name?: string;
  version?: string;
}

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: number | string | null;
  method?: string;
  params?: Record<string, unknown>;
}

interface JsonRpcResult {
  jsonrpc: "2.0";
  id: number | string | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

/**
 * Minimal MCP stdio server. It exposes this process's tool registry to other
 * agents and uses the same permission gate as the interactive CLI.
 */
export class McpServer {
  private readonly registry: ToolRegistry;
  private readonly workspace: Workspace;
  private readonly gate: PermissionGate;
  private readonly name: string;
  private readonly version: string;
  private readonly todos: TodoStore = { items: [] };
  private readonly controller = new AbortController();

  constructor(options: McpServerOptions) {
    this.registry = options.registry;
    this.workspace = options.workspace;
    this.gate = options.gate;
    this.name = options.name ?? "byt-harness";
    this.version = options.version ?? readVersion();
  }

  async handle(raw: unknown): Promise<JsonRpcResult | null> {
    if (typeof raw !== "object" || raw === null) {
      return { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } };
    }
    const request = raw as JsonRpcRequest;
    if (request.id === undefined) return null; // notification
    const id = request.id ?? null;
    if (request.jsonrpc !== "2.0" || typeof request.method !== "string") {
      return { jsonrpc: "2.0", id, error: { code: -32600, message: "Invalid Request" } };
    }
    switch (request.method) {
      case "initialize":
        return {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: MCP_PROTOCOL_VERSION,
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: this.name, version: this.version },
          },
        };
      case "notifications/initialized":
      case "initialized":
        return null;
      case "ping":
        return { jsonrpc: "2.0", id, result: {} };
      case "tools/list":
        return {
          jsonrpc: "2.0",
          id,
          result: {
            tools: this.registry.list().map((tool) => ({
              name: tool.name,
              description: tool.description,
              inputSchema: inputSchema(tool),
              annotations: { readOnlyHint: tool.readOnly },
            })),
          },
        };
      case "tools/call":
        return this.callTool(id, request.params);
      default:
        return {
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: `Method not found: ${request.method}` },
        };
    }
  }

  private async callTool(
    id: number | string | null,
    params: Record<string, unknown> | undefined,
  ): Promise<JsonRpcResult> {
    const name = typeof params?.name === "string" ? params.name : "";
    const tool = this.registry.get(name);
    if (!tool) {
      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32602, message: `Unknown tool: ${name || "(missing name)"}` },
      };
    }
    const input = params?.arguments ?? {};
    let preview: string | undefined;
    try {
      preview = await tool.preview?.(input, this.workspace);
    } catch {
      preview = undefined;
    }
    const decision = await this.gate.check({
      tool: tool.name,
      readOnly: tool.readOnly,
      key: tool.permissionKey(input),
      input,
      summary: preview ?? `call ${tool.name}`,
    });
    if (!decision.allowed) {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: `Permission denied: ${decision.reason}` }],
          isError: true,
        },
      };
    }
    const ctx: ToolContext = {
      workspace: this.workspace,
      signal: this.controller.signal,
      todos: this.todos,
    };
    try {
      const text = await this.registry.execute(tool.name, input, ctx);
      return {
        jsonrpc: "2.0",
        id,
        result: { content: [{ type: "text", text }], isError: false },
      };
    } catch (error) {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }],
          isError: true,
        },
      };
    }
  }

  abort(): void {
    this.controller.abort();
  }
}

function inputSchema(tool: Tool): Record<string, unknown> {
  if (tool.jsonSchema) return tool.jsonSchema;
  return z.toJSONSchema(tool.parameters, { target: "draft-7" }) as Record<string, unknown>;
}

export async function runMcpServer(options: McpServerOptions): Promise<void> {
  const server = new McpServer(options);
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  let queue = Promise.resolve();
  rl.on("line", (line) => {
    if (line.trim() === "") return;
    queue = queue.then(async () => {
      let request: unknown;
      try {
        request = JSON.parse(line);
      } catch {
        process.stdout.write(`${JSON.stringify({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "Parse error" },
        })}\n`);
        return;
      }
      const response = await server.handle(request);
      if (response) process.stdout.write(`${JSON.stringify(response)}\n`);
    });
  });
  await new Promise<void>((resolve) => rl.once("close", resolve));
  await queue;
  server.abort();
}
