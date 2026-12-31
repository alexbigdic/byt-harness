import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { compactMessages } from "../context/compact.js";
import { estimateToolTokens } from "../context/tokens.js";
import type { PermissionDecision, PermissionGate } from "../permissions.js";
import type { ChatMessage, ImageInput, Provider, ToolCall, Usage } from "../providers/types.js";
import type { LspServerCommand } from "../lsp/servers.js";
import type { HookRunner } from "../hooks.js";
import type { ToolRegistry } from "../tools/registry.js";
import type { Tool, ToolContext, TodoStore } from "../tools/types.js";
import type { TraceSink } from "../trace.js";
import type { CheckpointStore } from "../checkpoints.js";
import type { MemoryStore } from "../memory/store.js";
import type { Workspace } from "../workspace.js";
import type { AgentCallJournal, AgentCallState, AgentToolResult } from "../session/run-state.js";

/** Persisted progress used to continue a run after a crash, abort or provider failure. */
export interface AgentResumeInput {
  /** Transcript messages after the system prompt, including the interrupted progress. */
  messages: ChatMessage[];
  /** Tokens already spent by earlier attempts of this run. */
  totalTokens: number;
  /** Provider turns already completed (each persisted assistant message counts once). */
  turns: number;
  /** Tool call states for the assistant batch at the tail of `messages`. */
  calls: Record<string, AgentCallState>;
}

export interface AgentRunOptions {
  provider: Provider;
  model: string;
  systemPrompt: string;
  userMessage: string;
  /** Images attached to the first user message. */
  userImages?: ImageInput[];
  registry: ToolRegistry;
  gate: PermissionGate;
  workspace: Workspace;
  maxTurns?: number;
  maxTokens?: number;
  /** Stop before a new turn once cumulative usage reaches this budget. */
  maxTotalTokens?: number;
  temperature?: number;
  signal?: AbortSignal;
  trace?: TraceSink;
  /** Prior conversation, without the system prompt. */
  history?: ChatMessage[];
  /** Enables automatic history compaction when set. */
  contextWindow?: number;
  compactThreshold?: number;
  /** Persists newly produced messages (user, assistant, tool). */
  onMessage?: (message: ChatMessage) => void | Promise<void>;
  /** Enables the subagent tool when supplied. */
  runSubagent?: ToolContext["runSubagent"];
  /** Shared long-term memory store for the memory tools. */
  memory?: MemoryStore;
  /** Enables file checkpoints around modifying tool calls. */
  checkpoints?: CheckpointStore;
  /** Language servers available to the lsp tool. */
  lspServers?: Record<string, LspServerCommand>;
  /** preToolUse/postToolUse hooks around tool execution. */
  hooks?: HookRunner;
  /** Directory for spilling oversized tool results so the model can page them. */
  artifactDir?: string;
  /** Durable hooks used by session checkpoints to make side effects at-most-once. */
  journal?: AgentCallJournal;
  /** Continue an interrupted run from persisted progress instead of a new user message. */
  resume?: AgentResumeInput;
}

export type AgentEvent =
  | { type: "turn"; index: number }
  | { type: "text_delta"; text: string }
  | { type: "tool_start"; id: string; name: string; input: unknown }
  | { type: "tool_decision"; id: string; name: string; decision: PermissionDecision }
  | { type: "tool_result"; id: string; name: string; ok: boolean; content: string }
  | { type: "usage"; usage: Usage }
  | { type: "context_compact"; beforeTokens: number; afterTokens: number; budget: number }
  | { type: "done"; messages: ChatMessage[] }
  | { type: "error"; error: Error };

interface ToolCallAccumulator {
  id: string;
  name: string;
  arguments: string;
}

interface PreparedCall {
  call: ToolCall;
  input?: unknown;
  tool?: Tool;
  decision?: PermissionDecision;
  error?: string;
  cachedResult?: AgentToolResult;
}

const MAX_TOOL_RESULT_CHARS = 40_000;
const MAX_TRACE_RESULT_CHARS = 4_000;

export async function* runAgent(options: AgentRunOptions): AsyncGenerator<AgentEvent, void, void> {
  const signal = options.signal ?? new AbortController().signal;
  const todos: TodoStore = { items: [] };
  const maxTurns = options.maxTurns ?? 50;
  const resume = options.resume;
  let totalTokens = resume?.totalTokens ?? 0;
  const firstUser: ChatMessage = { role: "user", content: options.userMessage };
  if (options.userImages && options.userImages.length > 0) firstUser.images = options.userImages;
  const messages: ChatMessage[] = resume
    ? [{ role: "system", content: options.systemPrompt }, ...resume.messages]
    : [
        { role: "system", content: options.systemPrompt },
        ...(options.history ?? []),
        firstUser,
      ];
  const definitions = options.registry.definitions();
  const toolTokens = estimateToolTokens(definitions);

  const persist = async (message: ChatMessage): Promise<Error | undefined> => {
    if (!options.onMessage) return undefined;
    try {
      await options.onMessage(message);
      return undefined;
    } catch (error) {
      return toError(error);
    }
  };

  if (!resume) {
    const initialError = await persist(messages[messages.length - 1]!);
    if (initialError) {
      yield { type: "error", error: initialError };
      return;
    }
  }

  const context: ToolContext = {
    workspace: options.workspace,
    signal,
    todos,
    runSubagent: options.runSubagent,
    artifactDir: options.artifactDir,
  };

  /**
   * Prepares and executes one assistant tool-call batch. Completed calls from
   * an interrupted attempt are replayed from their recorded result; a
   * side-effecting call whose outcome is unknown is never executed twice.
   */
  const executeToolBatch = async function* (
    toolCalls: ToolCall[],
    existingAnswered?: Set<string>,
    resumeCalls?: Record<string, AgentCallState>,
  ): AsyncGenerator<AgentEvent, boolean, void> {
    const prepared: PreparedCall[] = [];
    for (const call of toolCalls) {
      if (existingAnswered?.has(call.id)) continue;
      if (signal.aborted) {
        yield { type: "error", error: abortError() };
        return false;
      }
      const name = call.function.name;
      const rawArguments = call.function.arguments || "{}";
      let input: unknown;
      try {
        input = rawArguments.trim() === "" ? {} : JSON.parse(rawArguments);
      } catch (error) {
        prepared.push({ call, error: `Invalid JSON arguments: ${errorText(error)}` });
        continue;
      }
      const tool = options.registry.get(name);
      if (!tool) {
        prepared.push({ call, error: `Unknown tool: ${name || "(missing name)"}` });
        continue;
      }

      const prior = resumeCalls?.[call.id];
      if (prior?.status === "completed" && prior.result) {
        prepared.push({ call, input, tool, cachedResult: prior.result });
        continue;
      }
      if (prior?.status === "started" && !tool.readOnly) {
        prepared.push({
          call,
          input,
          tool,
          cachedResult: {
            ok: false,
            content:
              `Error: ${name} was already running when the previous run was interrupted. ` +
              "It was not retried automatically because its side effects are unknown; " +
              "inspect the workspace state before asking to run it again.",
          },
        });
        continue;
      }

      yield { type: "tool_start", id: call.id, name, input };
      let summary = previewInput(input);
      if (tool.preview) {
        try {
          const preview = await tool.preview(input, options.workspace);
          if (preview) summary = preview;
        } catch {
          // Preview is best-effort; permission can still proceed with JSON input.
        }
      }
      let decision: PermissionDecision;
      try {
        decision = await options.gate.check({
          tool: name,
          readOnly: tool.readOnly,
          key: tool.permissionKey(input),
          input,
          summary,
        });
      } catch (error) {
        const normalized = toError(error);
        options.trace?.write({ type: "error", message: normalized.message });
        yield { type: "error", error: normalized };
        return false;
      }
      options.trace?.write({
        type: "tool_decision",
        id: call.id,
        name,
        allowed: decision.allowed,
        reason: decision.reason,
        source: decision.source,
      });
      yield { type: "tool_decision", id: call.id, name, decision };
      prepared.push({ call, input, tool, decision });
    }

    const allowed = prepared.filter(
      (entry): entry is PreparedCall & { input: unknown; tool: Tool; decision: PermissionDecision } =>
        entry.cachedResult === undefined &&
        entry.tool !== undefined &&
        entry.decision?.allowed === true &&
        entry.error === undefined,
    );

    let journalError: Error | undefined;
    const results = new Map<string, AgentToolResult>();
    const runOne = async (entry: PreparedCall & { input: unknown; tool: Tool }): Promise<void> => {
      try {
        await options.journal?.onCallStart?.(entry.call);
      } catch (error) {
        journalError = toError(error);
        return;
      }
      const name = entry.call.function.name;
      const checkpoint = options.checkpoints && !entry.tool.readOnly
        ? await options.checkpoints.begin(`${entry.tool.name} ${entry.call.id}`, options.workspace.root).catch(() => undefined)
        : undefined;

      if (options.hooks) {
        const pre = await options.hooks.run("preToolUse", {
          tool: name,
          input: entry.input,
          callId: entry.call.id,
        });
        options.trace?.write({ type: "hook", event: "preToolUse", tool: name, blocked: pre.blocked, results: pre.results });
        if (pre.blocked) {
          results.set(entry.call.id, {
            ok: false,
            content: `Error: blocked by preToolUse hook: ${pre.reason ?? "no reason given"}`,
          });
          await checkpoint?.commit().catch(() => undefined);
          return;
        }
      }

      let outcome: AgentToolResult;
      try {
        const content = await options.registry.execute(
          name,
          entry.input,
          checkpoint ? { ...context, checkpoint } : context,
        );
        outcome = { ok: true, content };
      } catch (error) {
        outcome = { ok: false, content: `Error: ${errorText(error)}` };
      } finally {
        await checkpoint?.commit().catch(() => undefined);
      }
      results.set(entry.call.id, outcome);

      if (options.hooks) {
        const post = await options.hooks.run("postToolUse", {
          tool: name,
          input: entry.input,
          callId: entry.call.id,
          result: outcome,
        });
        options.trace?.write({ type: "hook", event: "postToolUse", tool: name, blocked: post.blocked, results: post.results });
      }
    };

    if (allowed.length > 0) {
      if (allowed.every((entry) => entry.tool.readOnly)) {
        await Promise.all(allowed.map(runOne));
      } else {
        for (const entry of allowed) {
          await runOne(entry);
          if (journalError) break;
        }
      }
    }
    if (journalError) {
      const error = journalError;
      options.trace?.write({ type: "error", message: error.message });
      yield { type: "error", error };
      return false;
    }
    if (signal.aborted) {
      yield { type: "error", error: abortError() };
      return false;
    }

    for (const entry of prepared) {
      const name = entry.call.function.name;
      const result: AgentToolResult = entry.cachedResult
        ? entry.cachedResult
        : entry.error
          ? { ok: false, content: `Error: ${entry.error}` }
          : entry.decision?.allowed === false
            ? { ok: false, content: `Error: permission denied: ${entry.decision.reason}` }
            : results.get(entry.call.id) ?? { ok: false, content: "Error: tool was not executed" };
      try {
        await options.journal?.onCallComplete?.(entry.call, result);
      } catch (error) {
        const normalized = toError(error);
        options.trace?.write({ type: "error", message: normalized.message });
        yield { type: "error", error: normalized };
        return false;
      }
      const content = await spillOrTruncate(result.content, {
        artifactDir: options.artifactDir,
        id: entry.call.id,
        name,
      });
      const toolMessage: ChatMessage = { role: "tool", tool_call_id: entry.call.id, content };
      messages.push(toolMessage);
      const toolPersistError = await persist(toolMessage);
      if (toolPersistError) {
        yield { type: "error", error: toolPersistError };
        return false;
      }
      options.trace?.write({
        type: "tool_result",
        id: entry.call.id,
        name,
        ok: result.ok,
        content: truncate(result.content, MAX_TRACE_RESULT_CHARS),
      });
      yield { type: "tool_result", id: entry.call.id, name, ok: result.ok, content };
    }
    return true;
  };

  if (resume) {
    let lastAssistant = -1;
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      if (messages[index]!.role === "assistant") {
        lastAssistant = index;
        break;
      }
    }
    const trailing = lastAssistant >= 0 ? messages[lastAssistant]! : undefined;
    if (trailing && lastAssistant === messages.length - 1 && !(trailing.tool_calls?.length)) {
      // The previous attempt persisted its final assistant answer but stopped
      // before the run was marked complete. There is nothing left to ask.
      yield { type: "done", messages };
      return;
    }
    if (trailing?.tool_calls && trailing.tool_calls.length > 0) {
      const answered = new Set<string>();
      for (let index = lastAssistant + 1; index < messages.length; index += 1) {
        const message = messages[index]!;
        if (message.role === "tool" && message.tool_call_id) answered.add(message.tool_call_id);
      }
      const missing = trailing.tool_calls.filter((call) => !answered.has(call.id));
      if (missing.length > 0) {
        const finished = yield* executeToolBatch(trailing.tool_calls, answered, resume.calls);
        if (!finished) return;
      }
    }
  }

  for (let turn = resume?.turns ?? 0; turn < maxTurns; turn += 1) {
    if (signal.aborted) {
      yield { type: "error", error: abortError() };
      return;
    }
    if (options.maxTotalTokens !== undefined && totalTokens >= options.maxTotalTokens) {
      const error = new Error(`Reached total token budget (${options.maxTotalTokens}).`);
      options.trace?.write({ type: "error", message: error.message });
      yield { type: "error", error };
      return;
    }
    yield { type: "turn", index: turn };

    let requestMessages = messages;
    if (options.contextWindow !== undefined) {
      const compaction = compactMessages(messages, {
        contextWindow: options.contextWindow,
        threshold: options.compactThreshold,
        reserveTokens: (options.maxTokens ?? 2048) + toolTokens,
      });
      if (compaction.compacted) {
        requestMessages = compaction.messages;
        options.trace?.write({
          type: "context_compact",
          before_tokens: compaction.beforeTokens,
          after_tokens: compaction.afterTokens,
          budget: compaction.budget,
        });
        yield {
          type: "context_compact",
          beforeTokens: compaction.beforeTokens,
          afterTokens: compaction.afterTokens,
          budget: compaction.budget,
        };
      }
    }

    const assistantText: string[] = [];
    const accumulators = new Map<number, ToolCallAccumulator>();
    try {
      for await (const event of options.provider.stream({
        model: options.model,
        messages: requestMessages,
        tools: definitions,
        maxTokens: options.maxTokens,
        temperature: options.temperature,
        signal,
      })) {
        if (event.type === "text_delta") {
          assistantText.push(event.text);
          yield { type: "text_delta", text: event.text };
        } else if (event.type === "tool_call_delta") {
          const accumulator = accumulators.get(event.index) ?? {
            id: "",
            name: "",
            arguments: "",
          };
          if (event.id) accumulator.id = event.id;
          if (event.name) accumulator.name += event.name;
          if (event.argumentsDelta) accumulator.arguments += event.argumentsDelta;
          accumulators.set(event.index, accumulator);
        } else if (event.type === "usage") {
          totalTokens += event.usage.totalTokens;
          yield { type: "usage", usage: event.usage };
        } else if (event.type === "error") {
          options.trace?.write({ type: "error", message: event.error.message });
          yield { type: "error", error: event.error };
          return;
        }
      }
    } catch (error) {
      const normalized = toError(error);
      options.trace?.write({ type: "error", message: normalized.message });
      yield { type: "error", error: normalized };
      return;
    }

    const text = assistantText.join("");
    const toolCalls = assembleToolCalls(accumulators);
    const assistantMessage: ChatMessage = {
      role: "assistant",
      content: text === "" ? null : text,
    };
    if (toolCalls.length > 0) assistantMessage.tool_calls = toolCalls;
    messages.push(assistantMessage);
    const assistantPersistError = await persist(assistantMessage);
    if (assistantPersistError) {
      yield { type: "error", error: assistantPersistError };
      return;
    }
    options.trace?.write({
      type: "assistant",
      content: text,
      tool_calls: toolCalls.map((call) => ({
        id: call.id,
        name: call.function.name,
        arguments: call.function.arguments,
      })),
    });

    if (toolCalls.length === 0) {
      yield { type: "done", messages };
      return;
    }

    const batchComplete = yield* executeToolBatch(toolCalls);
    if (!batchComplete) return;
  }

  const error = new Error(`Reached max turns (${maxTurns}) without a final answer.`);
  options.trace?.write({ type: "error", message: error.message });
  yield { type: "error", error };
}

async function spillOrTruncate(
  content: string,
  options: { artifactDir?: string; id: string; name: string },
): Promise<string> {
  if (content.length <= MAX_TOOL_RESULT_CHARS || !options.artifactDir) {
    return truncate(content, MAX_TOOL_RESULT_CHARS);
  }
  const safeName = `${options.name}-${options.id}`
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 120) || "tool-output";
  const artifact = `${safeName}.txt`;
  try {
    await mkdir(options.artifactDir, { recursive: true });
    await writeFile(join(options.artifactDir, artifact), content, "utf8");
  } catch {
    return truncate(content, MAX_TOOL_RESULT_CHARS);
  }
  const preview = content.slice(0, 4_000);
  return `${preview}\n\n[Output truncated: ${content.length} chars. Full result saved as ${artifact}. ` +
    `Use read_tool_output with name "${artifact}" and optional offset/limit to read more.]`;
}

function assembleToolCalls(accumulators: Map<number, ToolCallAccumulator>): ToolCall[] {
  return [...accumulators.entries()]
    .sort(([a], [b]) => a - b)
    .map(([index, accumulator]) => ({
      id: accumulator.id || `call_${index}`,
      type: "function" as const,
      function: {
        name: accumulator.name,
        arguments: accumulator.arguments,
      },
    }));
}

function previewInput(input: unknown): string {
  try {
    const text = JSON.stringify(input);
    return truncate(text ?? String(input), 400);
  } catch {
    return truncate(String(input), 400);
  }
}

function truncate(text: string, limit: number): string {
  if (text.length <= limit) return text;
  return `${text.slice(0, limit)}\n[truncated at ${limit} characters]`;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function toError(error: unknown): Error {
  if (error instanceof Error) return error;
  return new Error(String(error));
}

function abortError(): Error {
  const error = new Error("Aborted");
  error.name = "AbortError";
  return error;
}
