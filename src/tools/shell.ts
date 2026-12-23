import { spawn, type ChildProcess } from "node:child_process";
import { stat } from "node:fs/promises";
import { createSandboxPlan, type SandboxOptions } from "../sandbox.js";
import { z } from "zod";
import { defineTool, ToolError } from "./types.js";

const MAX_STREAM_BYTES = 64 * 1024;

const shellSchema = z.object({
  command: z.string().min(1).describe("Shell command to run"),
  cwd: z.string().optional().describe("Working directory relative to the workspace root (default .)"),
  timeout_ms: z
    .number()
    .int()
    .min(1000)
    .max(600000)
    .optional()
    .describe("Timeout in milliseconds (default 120000)"),
});

export const runCommandTool = defineTool({
  name: "run_command",
  description:
    "Run a shell command inside the workspace. Returns exit code, stdout, and stderr. " +
    "Use this for builds, tests, and git; prefer read_file/glob/grep for reading.",
  readOnly: false,
  parameters: shellSchema,
  permissionKey: (input) => `run_command:${input.command}`,
  async execute(input, ctx) {
    const denied = commandDeniedReason(input.command);
    if (denied) throw new ToolError(`Command blocked by denylist: ${denied}`);
    const cwd = ctx.workspace.resolve(input.cwd ?? ".");
    const info = await stat(cwd).catch(() => null);
    if (info === null) throw new ToolError(`Working directory not found: ${input.cwd ?? "."}`);
    if (!info.isDirectory()) throw new ToolError(`Not a directory: ${input.cwd ?? "."}`);
    return runShell(input.command, cwd, input.timeout_ms ?? 120_000, ctx.signal);
  },
});

export function runShell(
  command: string,
  cwd: string,
  timeoutMs: number,
  signal: AbortSignal,
  options: SandboxOptions & { env?: Record<string, string> } = {},
): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    if (signal.aborted) {
      reject(abortError());
      return;
    }

    const sandbox = createSandboxPlan(command, cwd, options);
    // Never hand the harness's own credentials to arbitrary commands.
    const env = { ...process.env };
    delete env.BYT_API_KEY;
    delete env.OPENAI_API_KEY;
    const child = spawn(sandbox.command, sandbox.args, {
      cwd,
      shell: false,
      env: options.env ? { ...env, ...options.env } : env,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    let stdoutTruncated = false;
    let stderrTruncated = false;
    let timedOut = false;
    let aborted = false;

    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      if (Buffer.byteLength(stdout) >= MAX_STREAM_BYTES) {
        stdoutTruncated = true;
        return;
      }
      stdout += chunk;
    });
    child.stderr?.on("data", (chunk: string) => {
      if (Buffer.byteLength(stderr) >= MAX_STREAM_BYTES) {
        stderrTruncated = true;
        return;
      }
      stderr += chunk;
    });

    const timer = setTimeout(() => {
      timedOut = true;
      terminate(child);
    }, timeoutMs);
    timer.unref();

    const onAbort = (): void => {
      aborted = true;
      terminate(child);
    };
    signal.addEventListener("abort", onAbort, { once: true });

    const cleanup = (): void => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    };

    child.on("error", (error) => {
      cleanup();
      reject(new ToolError(`Failed to start command: ${error.message}${sandbox.warning ? ` (${sandbox.warning})` : ""}`));
    });

    child.on("close", (code, exitSignal) => {
      cleanup();
      if (aborted) {
        reject(abortError());
        return;
      }
      const parts: string[] = [];
      parts.push(`[sandbox: ${sandbox.kind}${sandbox.warning ? `; ${sandbox.warning}` : ""}]`);
      if (timedOut) parts.push(`[command timed out after ${timeoutMs}ms]`);
      parts.push(
        code === null
          ? `exit code: none (signal ${exitSignal ?? "unknown"})`
          : `exit code: ${code}`,
      );
      parts.push(`stdout:\n${stdout === "" ? "(empty)" : stdout}${stdoutTruncated ? "\n[stdout truncated]" : ""}`);
      parts.push(`stderr:\n${stderr === "" ? "(empty)" : stderr}${stderrTruncated ? "\n[stderr truncated]" : ""}`);
      resolve(parts.join("\n"));
    });
  });
}

function terminate(child: ChildProcess): void {
  if (child.pid === undefined) return;
  try {
    if (process.platform === "win32") child.kill("SIGTERM");
    else process.kill(-child.pid, "SIGTERM");
  } catch {
    // The process may already be gone.
  }
  const timer = setTimeout(() => {
    if (child.pid === undefined) return;
    try {
      if (process.platform === "win32") child.kill("SIGKILL");
      else process.kill(-child.pid, "SIGKILL");
    } catch {
      // Already gone.
    }
  }, 1500);
  timer.unref();
}

function abortError(): Error {
  const error = new Error("Command aborted");
  error.name = "AbortError";
  return error;
}

const DENYLIST: Array<[RegExp, string]> = [
  [/\b(?:sudo|doas|su)\b/i, "privilege escalation is not allowed"],
  [/\b(?:mkfs(?:\.\w+)?|fdisk|parted|wipefs|mkswap)\b/i, "disk formatting is not allowed"],
  [/\bdd\b[^;&|]*\bof=\s*\/dev\//i, "raw device writes are not allowed"],
  [/>\s*\/dev\/(?:sd|hd|nvme|disk)/i, "raw device writes are not allowed"],
  [/\b(?:shutdown|reboot|poweroff|halt)\b/i, "system power control is not allowed"],
  [/\bchmod\s+(?:-R\s+)?(?:777|a\+rwx)\s+\/(?:\s|$)/i, "world-writable root is not allowed"],
  [/\b(?:curl|wget)\b[^|;&]*\|\s*(?:sudo\s+)?(?:ba|z|k|da)?sh\b/i, "piping a download to a shell is not allowed"],
  [/\b(?:ba|z|k|da)?sh\b[^;&|]*\$\(\s*(?:curl|wget)\b/i, "evaluating a downloaded script is not allowed"],
  [/:\s*\(\s*\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/, "fork bomb is not allowed"],
  [
    /\brm\b(?=[^;&|]*\s-{1,2}(?:[a-z-]*r[a-z-]*|recursive))(?=[^;&|]*\s-{1,2}(?:[a-z-]*f[a-z-]*|force))[^;&|]*\s(?:\/(?:\*)?|~(?:\/|\s|$)|\$HOME(?:\/|\s|$)|\.\.(?:\/|\s|$))/i,
    "recursive delete outside the workspace is not allowed",
  ],
];

/** Returns a human-readable reason when a command is on the local denylist. */
export function commandDeniedReason(command: string): string | undefined {
  const normalized = command.replace(/\s+/g, " ").trim();
  for (const [pattern, reason] of DENYLIST) {
    if (pattern.test(normalized)) return reason;
  }
  return undefined;
}
