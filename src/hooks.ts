import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { runShell } from "./tools/shell.js";

export type HookEvent = "preToolUse" | "postToolUse";

export interface HookConfig {
  /** Tool-name glob such as "run_command", "write_*" or "*" (default "*"). */
  matcher?: string;
  command: string;
  /** Milliseconds before the hook is terminated (default 10000). */
  timeoutMs?: number;
}

export interface LoadedHooks {
  hooks: Partial<Record<HookEvent, HookConfig[]>>;
  warnings: string[];
  sources: string[];
}

export interface HookPayload {
  tool: string;
  input: unknown;
  /** Present for postToolUse. */
  result?: { ok: boolean; content: string };
  callId: string;
}

export interface HookResult {
  command: string;
  code: number;
  output: string;
}

export interface HookOutcome {
  blocked: boolean;
  reason?: string;
  results: HookResult[];
}

const EVENTS: HookEvent[] = ["preToolUse", "postToolUse"];
const MAX_HOOKS = 20;
const MAX_OUTPUT_CHARS = 4000;
const MAX_ENV_CHARS = 8000;
const DEFAULT_TIMEOUT_MS = 10_000;

/** Global hooks always load; workspace hooks need explicit trust. */
export async function loadHooks(options: {
  workspace: string;
  home?: string;
  allowWorkspaceHooks?: boolean;
  env?: NodeJS.ProcessEnv;
}): Promise<LoadedHooks> {
  const env = options.env ?? process.env;
  const allowWorkspace =
    options.allowWorkspaceHooks ?? env.BYT_ALLOW_WORKSPACE_HOOKS === "1";
  const warnings: string[] = [];
  const sources: string[] = [];
  const hooks: LoadedHooks["hooks"] = {};

  const roots = [join(options.home ?? homedir(), ".byt-harness", "hooks.json")];
  if (allowWorkspace) roots.push(join(options.workspace, ".byt", "hooks.json"));
  else if (await exists(join(options.workspace, ".byt", "hooks.json"))) {
    warnings.push(
      "workspace hooks found in .byt/hooks.json but not loaded; pass --allow-workspace-hooks to trust them",
    );
  }

  for (const path of roots) {
    let raw: string;
    try {
      raw = await readFile(path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      warnings.push(`${path}: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      warnings.push(`${path}: invalid JSON (${error instanceof Error ? error.message : String(error)})`);
      continue;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      warnings.push(`${path}: expected a JSON object`);
      continue;
    }
    const record = parsed as Record<string, unknown>;
    const eventMap = isRecord(record.hooks) ? record.hooks : record;
    let count = 0;
    for (const event of EVENTS) {
      const value = eventMap[event];
      if (value === undefined) continue;
      if (!Array.isArray(value)) {
        warnings.push(`${path}: ${event} must be an array`);
        continue;
      }
      for (const item of value) {
        if (!isRecord(item) || typeof item.command !== "string" || item.command.trim() === "") {
          warnings.push(`${path}: each ${event} hook needs a non-empty command`);
          continue;
        }
        if (item.matcher !== undefined && typeof item.matcher !== "string") {
          warnings.push(`${path}: ${event} matcher must be a string`);
          continue;
        }
        if (item.timeoutMs !== undefined && (typeof item.timeoutMs !== "number" || item.timeoutMs <= 0)) {
          warnings.push(`${path}: ${event} timeoutMs must be a positive number`);
          continue;
        }
        const list = hooks[event] ?? [];
        if (list.length >= MAX_HOOKS) {
          warnings.push(`${path}: at most ${MAX_HOOKS} ${event} hooks are supported`);
          break;
        }
        list.push({
          command: item.command,
          ...(item.matcher !== undefined ? { matcher: item.matcher } : {}),
          ...(item.timeoutMs !== undefined ? { timeoutMs: item.timeoutMs } : {}),
        });
        hooks[event] = list;
        count += 1;
      }
    }
    if (count > 0) sources.push(`${path} (${count})`);
  }
  return { hooks, warnings, sources };
}

/** Glob match for hook matchers: `*` matches any run of characters, `?` one. */
export function matcherMatches(matcher: string | undefined, tool: string): boolean {
  if (!matcher || matcher === "*") return true;
  let source = "^";
  for (const char of matcher) {
    if (char === "*") source += ".*";
    else if (char === "?") source += ".";
    else source += char.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`${source}$`).test(tool);
}

export interface HookRunnerOptions {
  workspace: string;
  sessionId?: string;
  /** Aborts pending hooks (optional). */
  signal?: AbortSignal;
  /** Injected for tests; defaults to the sandboxed runShell. */
  run?: typeof runShell;
}

/** Execute the configured hooks for one tool call. */
export class HookRunner {
  constructor(
    private readonly loaded: LoadedHooks,
    private readonly options: HookRunnerOptions,
  ) {}

  hasHooks(event: HookEvent = "preToolUse"): boolean {
    return (this.loaded.hooks[event] ?? []).length > 0;
  }

  async run(event: HookEvent, payload: HookPayload): Promise<HookOutcome> {
    const configured = (this.loaded.hooks[event] ?? []).filter((hook) =>
      matcherMatches(hook.matcher, payload.tool),
    );
    if (configured.length === 0) return { blocked: false, results: [] };

    const results: HookResult[] = [];
    let blocked = false;
    let reason: string | undefined;
    for (const hook of configured) {
      if (this.options.signal?.aborted) break;
      const output = await (this.options.run ?? runShell)(
        hook.command,
        this.options.workspace,
        hook.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        this.options.signal ?? new AbortController().signal,
        {
          network: false,
          env: this.environment(event, payload),
        },
      );
      const code = exitCode(output);
      const clipped = output.length > MAX_OUTPUT_CHARS ? `${output.slice(0, MAX_OUTPUT_CHARS)}…` : output;
      results.push({ command: hook.command, code, output: clipped });
      if (event === "preToolUse" && code === 2 && !blocked) {
        blocked = true;
        reason = firstMeaningfulLine(output) ?? "blocked by preToolUse hook";
        break;
      }
    }
    return { blocked, ...(reason ? { reason } : {}), results };
  }

  private environment(event: HookEvent, payload: HookPayload): Record<string, string> {
    const env: Record<string, string> = {
      BYT_HOOK_EVENT: event,
      BYT_TOOL_NAME: payload.tool,
      BYT_TOOL_CALL_ID: payload.callId,
      BYT_WORKSPACE: this.options.workspace,
      BYT_TOOL_INPUT: clip(JSON.stringify(payload.input ?? {}), MAX_ENV_CHARS),
    };
    if (this.options.sessionId) env.BYT_SESSION_ID = this.options.sessionId;
    if (payload.result) {
      env.BYT_TOOL_OK = payload.result.ok ? "1" : "0";
      env.BYT_TOOL_RESULT = clip(payload.result.content, MAX_ENV_CHARS);
    }
    return env;
  }
}

/** runShell reports the exit code inside its text output; parse it back out. */
export function exitCode(output: string): number {
  const match = /^exit code: (\d+)$/m.exec(output);
  return match ? Number(match[1]) : 1;
}

function firstMeaningfulLine(output: string): string | undefined {
  const stdout = /^stdout:\n([\s\S]*?)\nstderr:/m.exec(output)?.[1] ?? "";
  const stderr = /^stderr:\n([\s\S]*)$/m.exec(output)?.[1] ?? "";
  for (const line of `${stdout}\n${stderr}`.split("\n")) {
    const trimmed = line.trim();
    if (
      trimmed &&
      trimmed !== "(empty)" &&
      !trimmed.startsWith("[sandbox:") &&
      !trimmed.startsWith("exit code:")
    ) {
      return trimmed.slice(0, 300);
    }
  }
  return undefined;
}

function clip(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit)}…`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function exists(path: string): Promise<boolean> {
  const { stat } = await import("node:fs/promises");
  return stat(path).then(
    () => true,
    () => false,
  );
}
