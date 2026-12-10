import { z } from "zod";
import type { Tool, ToolContext } from "../tools/types.js";
import { ToolError } from "../tools/types.js";
import { McpClient, type McpCallResult, type McpToolDefinition } from "./client.js";

export class McpTool implements Tool {
  readonly name: string;
  readonly description: string;
  readonly parameters = z.unknown();
  readonly jsonSchema: Record<string, unknown>;
  readonly readOnly: boolean;

  constructor(
    readonly client: McpClient,
    readonly originalName: string,
    definition: McpToolDefinition,
  ) {
    this.name = toolName(client.name, originalName);
    this.description = `[MCP ${client.name}] ${definition.description ?? originalName}`;
    this.jsonSchema = isObjectSchema(definition.inputSchema)
      ? definition.inputSchema
      : { type: "object", properties: {} };
    this.readOnly = definition.annotations?.readOnlyHint === true;
  }

  async execute(input: unknown, _ctx: ToolContext): Promise<string> {
    const args = isRecord(input) ? input : {};
    const result = await this.client.callTool(this.originalName, args);
    if (result.isError) throw new ToolError(formatResult(result) || "MCP tool returned an error");
    return formatResult(result);
  }

  permissionKey(input: unknown): string {
    return `mcp:${this.client.name}:${this.originalName}:${stableStringify(input)}`;
  }

  preview(input: unknown): string {
    return `${this.client.name}/${this.originalName} ${truncate(stableStringify(input), 300)}`;
  }
}

export function toolName(server: string, tool: string): string {
  const safe = (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, "_");
  return `mcp_${safe(server)}_${safe(tool)}`.slice(0, 64);
}

function formatResult(result: McpCallResult): string {
  if (Array.isArray(result.content)) {
    const parts = result.content.map((item) => {
      if (typeof item.text === "string") return item.text;
      if (item.type === "image") return `[image ${item.mimeType ?? "unknown"}]`;
      if (item.type === "resource" && typeof item.resource === "object" && item.resource) {
        const resource = item.resource as { text?: unknown; uri?: unknown };
        return typeof resource.text === "string" ? resource.text : `[resource ${String(resource.uri ?? "")}]`;
      }
      return JSON.stringify(item);
    });
    if (parts.length > 0) return parts.join("\n");
  }
  if (result.structuredContent !== undefined) return JSON.stringify(result.structuredContent);
  return JSON.stringify(result);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isObjectSchema(value: unknown): value is Record<string, unknown> {
  return isRecord(value) && (value.type === "object" || value.properties !== undefined);
}

function stableStringify(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

function truncate(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit)}…`;
}
