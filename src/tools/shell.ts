import { spawn, type ChildProcess } from "node:child_process";
import { stat } from "node:fs/promises";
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
    const cwd = ctx.workspace.resolve(input.cwd ?? ".");
    const info = await stat(cwd);
    if (!info.isDirectory()) throw new ToolError(`Not a directory: ${input.cwd ?? "."}`);
    return runShell(input.command, cwd, input.timeout_ms ?? 120_000, ctx.signal);
  },
});

export function runShell(
  command: string,
  cwd: string,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    if (signal.aborted) {
      reject(abortError());
      return;
    }

    const child = spawn(command, {
      cwd,
      shell: true,
      env: process.env,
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
      reject(new ToolError(`Failed to start command: ${error.message}`));
    });

    child.on("close", (code, exitSignal) => {
      cleanup();
      if (aborted) {
        reject(abortError());
        return;
      }
      const parts: string[] = [];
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
