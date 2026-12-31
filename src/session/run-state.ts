import { randomBytes } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ChatMessage, ImageInput, ToolCall } from "../providers/types.js";

export interface AgentToolResult {
  ok: boolean;
  content: string;
}

/** Per-call state for the tool batch in flight (or interrupted mid-batch). */
export interface AgentCallState {
  name: string;
  status: "pending" | "started" | "completed";
  result?: AgentToolResult;
}

/** Durable record of an in-flight run, enough to continue without repeating completed work. */
export interface RunState {
  version: 1;
  runId: string;
  sessionId: string;
  model: string;
  prompt: string;
  images?: ImageInput[];
  /** Number of transcript messages (without system) before this run's user message. */
  transcriptLength: number;
  status: "running" | "interrupted";
  startedAt: string;
  updatedAt: string;
  totalTokens: number;
  /** Tool calls from the latest assistant batch, keyed by provider call id. */
  calls: Record<string, AgentCallState>;
  error?: string;
}

/** Hooks the agent loop uses to journal side-effecting work before it happens. */
export interface AgentCallJournal {
  onCallStart?(call: ToolCall): void | Promise<void>;
  onCallComplete?(call: ToolCall, result: AgentToolResult): void | Promise<void>;
}

export const RUN_STATE_FILE = "run.json";

export class InvalidRunStateError extends Error {
  constructor(path: string, reason: string) {
    super(`invalid run state ${path}: ${reason}`);
    this.name = "InvalidRunStateError";
  }
}

export function newRunState(input: {
  sessionId: string;
  model: string;
  prompt: string;
  images?: ImageInput[];
  transcriptLength: number;
  runId: string;
  now?: string;
}): RunState {
  const now = input.now ?? new Date().toISOString();
  return {
    version: 1,
    runId: input.runId,
    sessionId: input.sessionId,
    model: input.model,
    prompt: input.prompt,
    ...(input.images && input.images.length > 0 ? { images: input.images } : {}),
    transcriptLength: input.transcriptLength,
    status: "running",
    startedAt: now,
    updatedAt: now,
    totalTokens: 0,
    calls: {},
  };
}

/** Atomically write `run.json` inside a session directory. */
export async function saveRunStateTo(dir: string, state: RunState): Promise<void> {
  const path = join(dir, RUN_STATE_FILE);
  const temp = join(dir, `${RUN_STATE_FILE}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
  try {
    await writeFile(temp, `${JSON.stringify(state, null, 2)}\n`, "utf8");
    await rename(temp, path);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
}

/** Read `run.json` from a session directory, or null when there is no interrupted run. */
export async function loadRunStateFrom(dir: string): Promise<RunState | null> {
  const path = join(dir, RUN_STATE_FILE);
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new InvalidRunStateError(path, "not valid JSON");
  }
  if (!isRunState(parsed)) throw new InvalidRunStateError(path, "missing or invalid fields");
  return parsed;
}

/**
 * Remove a run checkpoint. When `runId` is given, only that run's file is
 * removed so an older attempt can never delete a newer run's checkpoint.
 */
export async function clearRunStateFrom(dir: string, runId?: string): Promise<void> {
  if (runId !== undefined) {
    let current: RunState | null;
    try {
      current = await loadRunStateFrom(dir);
    } catch {
      return;
    }
    if (!current || current.runId !== runId) return;
  }
  await rm(join(dir, RUN_STATE_FILE), { force: true });
}

/**
 * Whether a transcript can be used as resume history for a run state. The
 * prompt at `transcriptLength` must still be the user message that began it.
 */
export function runStateMatchesMessages(state: RunState, messages: ChatMessage[]): boolean {
  const at = messages[state.transcriptLength];
  return at?.role === "user" && at.content === state.prompt;
}

function isRunState(value: unknown): value is RunState {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const state = value as Record<string, unknown>;
  if (state.version !== 1) return false;
  for (const key of ["runId", "sessionId", "model", "prompt", "startedAt", "updatedAt"] as const) {
    if (typeof state[key] !== "string") return false;
  }
  if (state.status !== "running" && state.status !== "interrupted") return false;
  if (typeof state.transcriptLength !== "number" || !Number.isInteger(state.transcriptLength) || state.transcriptLength < 0) return false;
  if (typeof state.totalTokens !== "number" || !Number.isFinite(state.totalTokens) || state.totalTokens < 0) return false;
  if (!state.calls || typeof state.calls !== "object" || Array.isArray(state.calls)) return false;
  for (const call of Object.values(state.calls as Record<string, unknown>)) {
    if (!call || typeof call !== "object" || Array.isArray(call)) return false;
    const entry = call as Record<string, unknown>;
    if (typeof entry.name !== "string") return false;
    if (entry.status !== "pending" && entry.status !== "started" && entry.status !== "completed") return false;
    if (entry.result !== undefined) {
      const result = entry.result as Record<string, unknown>;
      if (!result || typeof result.ok !== "boolean" || typeof result.content !== "string") return false;
    }
  }
  if (state.images !== undefined && !Array.isArray(state.images)) return false;
  if (state.error !== undefined && typeof state.error !== "string") return false;
  return true;
}
