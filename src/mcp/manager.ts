import { McpClient, type McpServerConfig, type McpToolDefinition } from "./client.js";
import { McpTool } from "./tools.js";
import type { Tool } from "../tools/types.js";

export interface McpManagerOptions {
  timeoutMs?: number;
}

/**
 * Owns a set of MCP servers and exposes their tools through the normal
 * ToolRegistry interface. Always close it when the host shuts down.
 */
export class McpManager {
  private readonly clients: McpClient[];
  private readonly toolList: Tool[];
  private closed = false;

  private constructor(clients: McpClient[], tools: Tool[]) {
    this.clients = clients;
    this.toolList = tools;
  }

  static async start(config: McpServerConfig[], options: McpManagerOptions = {}): Promise<McpManager> {
    const clients: McpClient[] = [];
    const tools: Tool[] = [];
    try {
      for (const server of config) {
        const client = new McpClient(server, { timeoutMs: options.timeoutMs });
        await client.start();
        clients.push(client);
        const definitions: McpToolDefinition[] = await client.listTools();
        for (const definition of definitions) {
          tools.push(new McpTool(client, definition.name, definition));
        }
      }
      return new McpManager(clients, tools);
    } catch (error) {
      await Promise.all(clients.map((client) => client.close()));
      throw error;
    }
  }

  get tools(): Tool[] {
    return [...this.toolList];
  }

  get servers(): string[] {
    return this.clients.map((client) => client.name);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await Promise.all(this.clients.map((client) => client.close()));
  }
}
