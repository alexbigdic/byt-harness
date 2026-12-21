import type { z } from "zod";
import type { DocumentIndex } from "../index/document-index.js";
import type { LspServerCommand } from "../lsp/servers.js";
import type { MemoryStore } from "../memory/store.js";
import type { Workspace } from "../workspace.js";

export type TodoStatus = "pending" | "in_progress" | "completed";

export interface TodoItem {
  content: string;
  status: TodoStatus;
}

export interface TodoStore {
  items: TodoItem[];
}

export type SubagentRole = "researcher" | "implementer" | "reviewer";

export interface SubagentRequest {
  prompt: string;
  maxTurns?: number;
  /** Optional role instruction prepended to the child system prompt. */
  role?: SubagentRole;
}

export interface SubagentResult {
  text: string;
  turns: number;
  usage?: { promptTokens: number; completionTokens: number; totalTokens: number };
}

export interface ToolContext {
  workspace: Workspace;
  signal: AbortSignal;
  todos: TodoStore;
  /** Optional per-run workspace index; tools may create one lazily. */
  documentIndex?: DocumentIndex;
  /** Optional child-agent runner, normally supplied by the CLI. */
  runSubagent?: (request: SubagentRequest) => Promise<SubagentResult>;
  /** Long-term memory store; the memory tools fall back to the default path. */
  memory?: MemoryStore;
  /** Backup sink; modifying tools capture the original file before writing. */
  checkpoint?: { capture(path: string): Promise<void> };
  /** Language servers by file extension, e.g. { cpp: { command: "clangd", args: [] } }. */
  lspServers?: Record<string, LspServerCommand>;
  /** Directory containing full tool outputs that were too large for context. */
  artifactDir?: string;
}

export interface Tool {
  readonly name: string;
  readonly description: string;
  readonly parameters: z.ZodType;
  /** Optional raw JSON schema for tools whose input is not modeled by zod. */
  readonly jsonSchema?: Record<string, unknown>;
  readonly readOnly: boolean;
  execute(input: unknown, ctx: ToolContext): Promise<string>;
  /** Key used for allowlist matching when a tool needs approval. */
  permissionKey(input: unknown): string;
  /** Optional approval preview, e.g. a diff for file writes. */
  preview?(input: unknown, workspace: Workspace): Promise<string | undefined> | string | undefined;
}

export type ToolInput = z.infer<z.ZodType>;

export class ToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ToolError";
  }
}

/**
 * Wraps a typed tool implementation with schema validation.
 */
export function defineTool<S extends z.ZodType>(spec: {
  name: string;
  description: string;
  readOnly: boolean;
  parameters: S;
  execute(input: z.infer<S>, ctx: ToolContext): Promise<string>;
  permissionKey?(input: z.infer<S>): string;
  preview?(input: z.infer<S>, workspace: Workspace): Promise<string | undefined> | string | undefined;
}): Tool {
  return {
    name: spec.name,
    description: spec.description,
    parameters: spec.parameters,
    readOnly: spec.readOnly,
    async execute(input, ctx) {
      const parsed = parseInput(spec.parameters, input);
      return spec.execute(parsed, ctx);
    },
    permissionKey(input) {
      const parsed = spec.parameters.safeParse(input);
      if (!parsed.success) return spec.name;
      return spec.permissionKey ? spec.permissionKey(parsed.data) : spec.name;
    },
    preview(input, workspace) {
      if (!spec.preview) return undefined;
      const parsed = spec.parameters.safeParse(input);
      if (!parsed.success) return undefined;
      return spec.preview(parsed.data, workspace);
    },
  };
}

export function parseInput<S extends z.ZodType>(schema: S, input: unknown): z.infer<S> {
  const result = schema.safeParse(input);
  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`)
      .join("; ");
    throw new ToolError(`Invalid input: ${details}`);
  }
  return result.data;
}
