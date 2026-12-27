import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";
import { defineTool, ToolError } from "./types.js";

const execFileAsync = promisify(execFile);
const MAX_OUTPUT_CHARS = 100_000;
const TIMEOUT_MS = 30_000;

async function runGit(
  cwd: string,
  args: string[],
): Promise<string> {
  try {
    const { stdout, stderr } = await execFileAsync("git", args, {
      cwd,
      timeout: TIMEOUT_MS,
      maxBuffer: 8 * 1024 * 1024,
      encoding: "utf8",
      env: { ...process.env, GIT_PAGER: "cat", PAGER: "cat" },
    });
    return format(args, stdout, stderr);
  } catch (error) {
    const failure = error as NodeJS.ErrnoException & {
      stdout?: string;
      stderr?: string;
      code?: number | string;
      killed?: boolean;
    };
    if (failure.code === "ENOENT") throw new ToolError("git is not installed or not on PATH");
    if (failure.killed) throw new ToolError(`git ${args.join(" ")} timed out after ${TIMEOUT_MS}ms`);
    const stdout = failure.stdout ?? "";
    const stderr = failure.stderr ?? failure.message;
    throw new ToolError(format(args, stdout, stderr, Number(failure.code) || 1));
  }
}

function format(args: string[], stdout: string, stderr: string, exitCode = 0): string {
  const parts = [`# git ${args.join(" ")} (exit ${exitCode})`];
  if (stdout.trim()) parts.push(stdout.trimEnd());
  if (stderr.trim()) parts.push(`[stderr]\n${stderr.trimEnd()}`);
  const text = parts.join("\n");
  return text.length <= MAX_OUTPUT_CHARS
    ? text
    : `${text.slice(0, MAX_OUTPUT_CHARS)}\n[… truncated at ${MAX_OUTPUT_CHARS} characters]`;
}

const infoSchema = z.object({
  operation: z
    .enum(["status", "diff", "log", "show", "branch"])
    .describe("Read-only git query"),
  path: z.string().optional().describe("Limit diff to this path (relative to the workspace)"),
  staged: z.boolean().optional().describe("For diff: show staged changes (--cached)"),
  rev: z.string().optional().describe("For show: revision (default HEAD)"),
  limit: z.number().int().min(1).max(100).optional().describe("For log: number of commits (default 10)"),
});

export const gitInfoTool = defineTool({
  name: "git_info",
  description:
    "Read-only git queries in the workspace: status, diff, log, show, branch. " +
    "Prefer this over run_command for inspecting repository state.",
  readOnly: true,
  parameters: infoSchema,
  async execute(input, ctx) {
    const cwd = ctx.workspace.root;
    switch (input.operation) {
      case "status":
        return runGit(cwd, ["status", "--short", "--branch"]);
      case "diff": {
        const args = ["diff", "--no-color", "--stat", "--patch"];
        if (input.staged) args.push("--cached");
        if (input.path) args.push("--", ctx.workspace.relative(ctx.workspace.resolve(input.path)));
        return runGit(cwd, args);
      }
      case "log":
        return runGit(cwd, ["log", "--oneline", "--decorate", `-n${input.limit ?? 10}`]);
      case "show":
        return runGit(cwd, ["show", "--stat", "--no-color", input.rev ?? "HEAD"]);
      case "branch":
        return runGit(cwd, ["branch", "--list", "-vv"]);
    }
  },
});

const changeSchema = z.object({
  operation: z.enum(["add", "commit", "push"]).describe("Mutating git operation"),
  paths: z.array(z.string()).optional().describe("For add: paths to stage"),
  message: z.string().optional().describe("For commit: commit message"),
  remote: z.string().optional().describe("For push: remote name to push to (default origin)"),
  branch: z.string().optional().describe("For push: branch name (default current branch)"),
  set_upstream: z.boolean().optional().describe("For push: set the upstream tracking branch"),
});

export const gitChangeTool = defineTool({
  name: "git_change",
  description:
    "Make a git change: stage paths (add), create a commit (commit), or push a branch " +
    "to a configured remote (push; never force-pushes). Requires approval like other writes.",
  readOnly: false,
  parameters: changeSchema,
  permissionKey(input) {
    if (input.operation === "commit") {
      return `git_change:commit:${(input.message ?? "").split("\n")[0]?.slice(0, 80)}`;
    }
    if (input.operation === "push") {
      return `git_change:push:${input.remote ?? "origin"}/${input.branch ?? "current"}`;
    }
    return `git_change:add:${(input.paths ?? []).join(",")}`;
  },
  async execute(input, ctx) {
    const cwd = ctx.workspace.root;
    if (input.operation === "add") {
      if (!input.paths || input.paths.length === 0) throw new ToolError("add requires paths");
      const paths = input.paths.map((path) => ctx.workspace.relative(ctx.workspace.resolve(path)));
      return runGit(cwd, ["add", "--", ...paths]);
    }
    if (input.operation === "push") {
      const remote = (input.remote ?? "origin").trim();
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(remote)) {
        throw new ToolError("push remote must be a configured remote name");
      }
      let branch = input.branch?.trim();
      if (!branch) {
        try {
          const { stdout } = await execFileAsync("git", ["symbolic-ref", "--short", "HEAD"], {
            cwd,
            timeout: TIMEOUT_MS,
            encoding: "utf8",
          });
          branch = stdout.trim();
        } catch {
          throw new ToolError("push requires a branch when HEAD is detached");
        }
      }
      if (
        !branch ||
        !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/.test(branch) ||
        branch.includes("..") ||
        branch.includes("//") ||
        branch.endsWith("/") ||
        branch.endsWith(".lock")
      ) {
        throw new ToolError("push branch must be a valid branch name");
      }
      const args = ["push"];
      if (input.set_upstream) args.push("--set-upstream");
      args.push(remote, `refs/heads/${branch}:refs/heads/${branch}`);
      return runGit(cwd, args);
    }
    const message = input.message?.trim();
    if (!message) throw new ToolError("commit requires a message");
    return runGit(cwd, ["commit", "-m", message]);
  },
});
