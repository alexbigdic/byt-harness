import { extname } from "node:path";
import type { ChatMessage, ToolCall } from "./providers/types.js";
import type { LoadedSession, SessionMeta } from "./session/store.js";

const IGNORED_TOOLS = new Set(["todo_write", "use_skill", "read_tool_output"]);
const ERROR_PREFIX = /^(?:Error|ToolError|Tool error|Permission denied|Command failed|Aborted|Request aborted)\b/i;

export interface LearningCandidate {
  key: string;
  toolSequence: string[];
  sessions: LoadedSession[];
  score: number;
  /** 0-1 confidence that this workflow is worth turning into a skill. */
  confidence: number;
}

export interface LearningAnalysis {
  considered: number;
  successful: number;
  candidates: LearningCandidate[];
  warnings: string[];
}

export interface LearningOptions {
  minRuns?: number;
  minToolCalls?: number;
  maxCandidates?: number;
}

/** A conservative success signal: a final answer, enough tools, and no obvious tool failure. */
export function isSuccessfulSession(messages: ChatMessage[], minToolCalls = 2): boolean {
  const toolCalls = messages.reduce(
    (count, message) => count + (message.role === "assistant" ? message.tool_calls?.length ?? 0 : 0),
    0,
  );
  if (toolCalls < minToolCalls) return false;
  const last = [...messages].reverse().find((message) => message.role !== "system");
  if (!last || last.role !== "assistant" || !last.content?.trim() || last.tool_calls?.length) {
    return false;
  }
  return !messages.some(
    (message) =>
      message.role === "tool" &&
      typeof message.content === "string" &&
      ERROR_PREFIX.test(message.content.trim()),
  );
}

function commandKey(command: string): string | undefined {
  const tokens = command.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return undefined;
  const first = tokens[0]!;
  const base = first.split("/").pop() ?? first;
  const sub = tokens.find((token, index) => index > 0 && !token.startsWith("-"));
  return sub ? `${base}:${sub}` : base;
}

/** Normalize one tool call into a stable, intentionally low-cardinality step. */
export function normalizeToolCall(call: ToolCall): string | undefined {
  const name = call.function.name;
  if (IGNORED_TOOLS.has(name)) return undefined;
  let args: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(call.function.arguments || "{}");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      args = parsed as Record<string, unknown>;
    }
  } catch {
    // Keep the tool name even when the model emitted malformed JSON.
  }
  if (name === "run_command") {
    const command = typeof args.command === "string" ? args.command : "";
    const key = commandKey(command);
    return key ? `run_command:${key}` : "run_command";
  }
  if (name === "read_file" || name === "write_file" || name === "edit_file") {
    const path = typeof args.path === "string" ? args.path : typeof args.file_path === "string" ? args.file_path : "";
    const ext = extname(path).replace(/^\./, "").toLowerCase() || "file";
    return `${name}:${ext}`;
  }
  return name;
}

export function extractToolSequence(messages: ChatMessage[]): string[] {
  const sequence: string[] = [];
  for (const message of messages) {
    if (message.role !== "assistant" || !message.tool_calls) continue;
    for (const call of message.tool_calls) {
      const step = normalizeToolCall(call);
      if (step && sequence.at(-1) !== step) sequence.push(step);
    }
  }
  return sequence;
}

export function analyzeSessions(
  sessions: LoadedSession[],
  options: LearningOptions = {},
): LearningAnalysis {
  const minRuns = options.minRuns ?? 2;
  const minToolCalls = options.minToolCalls ?? 2;
  const maxCandidates = options.maxCandidates ?? 20;
  const warnings: string[] = [];
  const groups = new Map<string, LoadedSession[]>();
  let successful = 0;
  for (const session of sessions) {
    if (!isSuccessfulSession(session.messages, minToolCalls)) continue;
    const sequence = extractToolSequence(session.messages);
    if (sequence.length < 2) continue;
    successful += 1;
    const key = sequence.join(">");
    const group = groups.get(key) ?? [];
    group.push(session);
    groups.set(key, group);
  }
  if (sessions.some((session) => session.skippedLines > 0)) {
    warnings.push("some transcripts had invalid lines and were partially analyzed");
  }
  const candidates: LearningCandidate[] = [];
  for (const [key, group] of groups) {
    if (group.length < minRuns) continue;
    candidates.push({
      key,
      toolSequence: key.split(">"),
      sessions: group,
      score: group.length * key.split(">").length,
      confidence: confidenceForCandidate(group.length, successful),
    });
  }
  candidates.sort((a, b) => b.score - a.score || b.sessions.length - a.sessions.length);
  return {
    considered: sessions.length,
    successful,
    candidates: candidates.slice(0, maxCandidates),
    warnings,
  };
}

/**
 * Confidence in a repeated workflow, from 0 to 1.
 *
 * More supporting sessions raise it (runs / (runs + 1)), and a larger share of
 * successful sessions lowers it when the workflow is rare among them. Two runs
 * that dominate the history score 0.67; three score 0.75; four score 0.8.
 */
export function confidenceForCandidate(runs: number, successful: number): number {
  if (runs <= 0) return 0;
  const share = successful > 0 ? Math.min(1, runs / successful) : 0;
  const evidence = runs / (runs + 1);
  return Math.round(evidence * (0.6 + 0.4 * share) * 100) / 100;
}

export function filterWorkspaceSessions(
  sessions: LoadedSession[],
  workspace: string,
): LoadedSession[] {
  return sessions.filter((session) => session.meta.workspace === workspace);
}

export function sessionIds(sessions: LoadedSession[]): string[] {
  return sessions.map((session) => session.meta.id);
}

export function sessionMetaList(sessions: LoadedSession[]): SessionMeta[] {
  return sessions.map((session) => session.meta);
}
