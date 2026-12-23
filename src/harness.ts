import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { buildSystemPrompt } from "./agent/prompt.js";
import { roleInstruction } from "./agent/roles.js";
import { runAgent, type AgentEvent, type AgentRunOptions } from "./agent/loop.js";
import type {
  ChatMessage,
  ImageInput,
  Provider,
  Usage,
} from "./providers/types.js";
import { PermissionGate, type PermissionGateOptions } from "./permissions.js";
import { repairHistory } from "./session/history.js";
import { SessionStore } from "./session/store.js";
import type { TraceSink } from "./trace.js";
import { createDefaultRegistry } from "./tools/index.js";
import type { Skill } from "./skills.js";
import { ToolRegistry } from "./tools/registry.js";
import type { SubagentRequest, SubagentResult, Tool } from "./tools/types.js";
import type { LspServerCommand } from "./lsp/servers.js";
import { autoLearnSkills, type AutoLearnOutcome } from "./skills-autolearn.js";
import type { HookRunner } from "./hooks.js";
import type { CheckpointStore } from "./checkpoints.js";
import type { MemoryStore } from "./memory/store.js";
import { Workspace } from "./workspace.js";

export interface HarnessOptions {
  provider: Provider;
  model: string;
  /** Workspace root, or a pre-opened Workspace. */
  workspace?: string | Workspace;
  /** Defaults to the built-in tool registry. */
  registry?: ToolRegistry | Tool[];
  /** Defaults to a read-only gate. Pass `{ mode: "yolo" }` for automation. */
  permission?: PermissionGate | PermissionGateOptions;
  systemPrompt?: string;
  contextWindow?: number;
  maxTurns?: number;
  maxTokens?: number;
  maxTotalTokens?: number;
  temperature?: number;
  trace?: TraceSink;
  /** Skills whose catalog is included in the default system prompt. */
  skills?: Skill[];
  /** A store enables `sessionId` persistence. Library default: no persistence. */
  sessionStore?: SessionStore | null;
  /** Long-term memory used by the memory tools. */
  memory?: MemoryStore;
  /** Enables checkpoints so file changes can be undone. */
  checkpoints?: CheckpointStore;
  /** Language servers by file extension for the lsp tool. */
  lspServers?: Record<string, LspServerCommand>;
  /** preToolUse/postToolUse hooks. */
  hooks?: HookRunner;
  /** Post-run skill learning. Enabled by default at threshold 0.7. */
  skillAutoLearn?: { enabled?: boolean; threshold?: number };
  /** Optional directory for spilling oversized tool results. */
  artifactDir?: string;
}

export interface HarnessRunOptions {
  history?: ChatMessage[];
  /** Images attached to this prompt. */
  images?: ImageInput[];
  sessionId?: string;
  signal?: AbortSignal;
  maxTurns?: number;
  maxTotalTokens?: number;
  /** Use a different model for this run only. */
  model?: string;
  onEvent?: (event: AgentEvent) => void | Promise<void>;
  onMessage?: (message: ChatMessage) => void | Promise<void>;
}

export interface HarnessRunResult {
  ok: boolean;
  text: string;
  messages: ChatMessage[];
  session: string | null;
  turns: number;
  usage: Usage | null;
  error: Error | null;
}

/**
 * A reusable, embeddable harness instance. The CLI is one client of this
 * runtime; HTTP servers, editors and MCP hosts can use the same facade.
 */
export class Harness {
  readonly provider: Provider;
  private currentModel: string;
  readonly workspace: Workspace;
  readonly registry: ToolRegistry;
  readonly gate: PermissionGate;
  readonly systemPrompt: string;
  readonly sessionStore: SessionStore | null;
  readonly lspServers?: Record<string, LspServerCommand>;
  readonly hooks?: HookRunner;
  private readonly autoLearn?: { threshold: number };
  readonly artifactDir?: string;
  readonly contextWindow: number;
  readonly maxTurns: number;
  readonly maxTokens?: number;
  readonly maxTotalTokens?: number;
  readonly temperature?: number;
  readonly trace?: TraceSink;
  readonly memory?: MemoryStore;
  readonly checkpoints?: CheckpointStore;
  readonly skills?: Skill[];

  constructor(options: HarnessOptions) {
    this.provider = options.provider;
    if (!options.model.trim()) throw new Error("model must not be empty");
    this.currentModel = options.model.trim();
    this.workspace =
      options.workspace instanceof Workspace
        ? options.workspace
        : new Workspace(options.workspace ?? process.cwd());
    this.registry =
      options.registry instanceof ToolRegistry
        ? options.registry
        : Array.isArray(options.registry)
          ? new ToolRegistry(options.registry)
          : createDefaultRegistry(options.skills);
    this.gate =
      options.permission instanceof PermissionGate
        ? options.permission
        : new PermissionGate(options.permission ?? { mode: "read-only" });
    this.sessionStore = options.sessionStore ?? null;
    this.lspServers = options.lspServers;
    this.hooks = options.hooks;
    const autoLearn = options.skillAutoLearn;
    this.autoLearn =
      autoLearn?.enabled === false
        ? undefined
        : { threshold: autoLearn?.threshold ?? 0.7 };
    this.artifactDir = options.artifactDir;
    this.contextWindow = options.contextWindow ?? 128_000;
    this.maxTurns = options.maxTurns ?? 50;
    this.maxTokens = options.maxTokens;
    this.maxTotalTokens = options.maxTotalTokens;
    this.temperature = options.temperature;
    this.trace = options.trace;
    this.memory = options.memory;
    this.checkpoints = options.checkpoints;
    this.systemPrompt =
      options.systemPrompt ??
      buildSystemPrompt({
        workspace: this.workspace.root,
        mode: this.gate.permissionMode,
        skills: options.skills,
      });
  }

  get model(): string {
    return this.currentModel;
  }

  /** Switch the model for subsequent turns in this session. */
  setModel(model: string): void {
    const next = model.trim();
    if (!next) throw new Error("model must not be empty");
    this.currentModel = next;
  }

  get permissionMode() {
    return this.gate.permissionMode;
  }

  /** Learn skills from repeated successful workflows, if enabled. */
  async autoLearnSkills(): Promise<AutoLearnOutcome | undefined> {
    if (!this.autoLearn) return undefined;
    return autoLearnSkills({
      workspace: this.workspace.root,
      provider: this.provider,
      model: this.currentModel,
      threshold: this.autoLearn.threshold,
      ...(this.sessionStore ? { sessionStore: this.sessionStore } : {}),
    });
  }

  async createSession(title = "untitled"): Promise<string> {
    if (!this.sessionStore) throw new Error("Harness has no sessionStore");
    const meta = await this.sessionStore.create({
      workspace: this.workspace.root,
      model: this.model,
      title,
    });
    return meta.id;
  }

  async listSessions() {
    return this.sessionStore ? this.sessionStore.list() : [];
  }

  /**
   * Streams normalized agent events. The caller owns the iterator and may
   * stop early; a `sessionId` requires a configured SessionStore.
   */
  async *stream(
    prompt: string,
    options: HarnessRunOptions = {},
  ): AsyncGenerator<AgentEvent, void, void> {
    if (prompt.trim() === "") throw new Error("prompt must not be empty");
    let history = options.history;
    let sessionId = options.sessionId;
    let onMessage = options.onMessage;

    if (sessionId !== undefined) {
      if (!this.sessionStore) throw new Error("sessionId requires a sessionStore");
      const loaded = await this.sessionStore.load(sessionId);
      history = history ?? repairHistory(loaded.messages.filter((message) => message.role !== "system"));
      onMessage = async (message) => {
        await this.sessionStore!.append(sessionId!, message);
        await options.onMessage?.(message);
      };
    }
    const childRegistry = new ToolRegistry(this.registry.list().filter((tool) => tool.name !== "subagent"));
    const signal = options.signal ?? new AbortController().signal;
    const artifactDir =
      this.artifactDir ??
      (this.sessionStore && sessionId !== undefined
        ? join(this.sessionStore.dir(sessionId), "artifacts")
        : undefined);
    const runSubagent = async (request: SubagentRequest): Promise<SubagentResult> => {
      let text = "";
      let turns = 0;
      let usage: Usage | undefined = undefined;
      for await (const event of runAgent({
        provider: this.provider,
        model: this.model,
        systemPrompt: [
          "You are a focused subagent. Complete the assignment using tools, then return a concise result.",
          ...(roleInstruction(request.role) ? [roleInstruction(request.role)!] : []),
          "",
          this.systemPrompt,
        ].join("\n"),
        userMessage: request.prompt,
        registry: childRegistry,
        gate: this.gate,
        workspace: this.workspace,
        maxTurns: request.maxTurns ?? 12,
        maxTokens: this.maxTokens,
        temperature: this.temperature,
        signal,
        contextWindow: this.contextWindow,
        artifactDir,
      })) {
        if (event.type === "text_delta") text += event.text;
        else if (event.type === "turn") turns += 1;
        else if (event.type === "usage") {
          usage = addUsage(usage, event.usage);
        } else if (event.type === "error") {
          throw event.error;
        }
      }
      return { text: text.trim() || "(no text)", turns, usage };
    };

    for await (const event of runAgent({
      provider: this.provider,
      model: options.model?.trim() || this.model,
      systemPrompt: this.systemPrompt,
      userMessage: prompt,
      userImages: options.images,
      registry: this.registry,
      gate: this.gate,
      workspace: this.workspace,
      maxTurns: options.maxTurns ?? this.maxTurns,
      maxTokens: this.maxTokens,
      maxTotalTokens: options.maxTotalTokens ?? this.maxTotalTokens,
      temperature: this.temperature,
      signal,
      trace: this.trace,
      hooks: this.hooks,
      history,
      contextWindow: this.contextWindow,
      onMessage,
      runSubagent,
      artifactDir,
    })) {
      await options.onEvent?.(event);
      yield event;
    }
    if (sessionId !== undefined) {
      await this.sessionStore?.touch(sessionId);
    }
  }

  async run(prompt: string, options: HarnessRunOptions = {}): Promise<HarnessRunResult> {
    let text = "";
    let messages: ChatMessage[] = [];
    let usage: Usage | null = null;
    let turns = 0;
    let error: Error | null = null;
    for await (const event of this.stream(prompt, options)) {
      if (event.type === "text_delta") text += event.text;
      else if (event.type === "turn") turns += 1;
      else if (event.type === "usage") {
        usage = addUsage(usage ?? undefined, event.usage);
      } else if (event.type === "done") messages = event.messages;
      else if (event.type === "error") error = event.error;
    }
    return {
      ok: error === null && messages.length > 0,
      text,
      messages,
      session: options.sessionId ?? null,
      turns,
      usage,
      error,
    };
  }
}

export function createHarness(options: HarnessOptions): Harness {
  return new Harness(options);
}

function addUsage(current: Usage | undefined, next: Usage): Usage {
  return {
    promptTokens: (current?.promptTokens ?? 0) + next.promptTokens,
    completionTokens: (current?.completionTokens ?? 0) + next.completionTokens,
    totalTokens: (current?.totalTokens ?? 0) + next.totalTokens,
  };
}
