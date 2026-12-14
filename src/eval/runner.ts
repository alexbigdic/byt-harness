import { spawn } from "node:child_process";
import { cp, mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, basename } from "node:path";
import { runAgent } from "../agent/loop.js";
import { buildSystemPrompt } from "../agent/prompt.js";
import { PermissionGate } from "../permissions.js";
import type { Provider, Usage } from "../providers/types.js";
import { createDefaultRegistry } from "../tools/index.js";
import { Workspace } from "../workspace.js";

export interface EvalTask {
  name: string;
  root: string;
  prompt: string;
  verifyScript: string;
  setupScript?: string;
  fixture?: string;
}

export interface EvalTaskResult {
  name: string;
  passed: boolean;
  turns: number;
  usage: Usage;
  durationMs: number;
  text: string;
  verifyOutput: string;
  error?: string;
}

export interface EvalReport {
  passed: number;
  total: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  durationMs: number;
  tasks: EvalTaskResult[];
}

export interface EvalRunOptions {
  provider: Provider;
  model: string;
  maxTurns?: number;
  contextWindow?: number;
  maxTokens?: number;
  temperature?: number;
  signal?: AbortSignal;
  /** Number of tasks to run in parallel (default 1). */
  concurrency?: number;
}

export async function discoverEvalTasks(root: string): Promise<EvalTask[]> {
  const entries = await readdir(root, { withFileTypes: true });
  const tasks: EvalTask[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const taskRoot = join(root, entry.name);
    const taskFile = join(taskRoot, "task.md");
    const verify = join(taskRoot, "verify.sh");
    try {
      await stat(taskFile);
      await stat(verify);
    } catch {
      continue;
    }
    tasks.push(await loadEvalTask(taskRoot));
  }
  return tasks.sort((a, b) => a.name.localeCompare(b.name));
}

export async function loadEvalTask(root: string): Promise<EvalTask> {
  const prompt = (await readFile(join(root, "task.md"), "utf8")).trim();
  if (prompt === "") throw new Error(`Eval task ${root} has an empty task.md`);
  const verifyScript = join(root, "verify.sh");
  const setup = join(root, "setup.sh");
  const fixture = join(root, "workspace");
  return {
    name: basename(root),
    root,
    prompt,
    verifyScript,
    ...(await exists(setup) ? { setupScript: setup } : {}),
    ...(await exists(fixture) ? { fixture } : {}),
  };
}

export async function runEvalTask(task: EvalTask, options: EvalRunOptions): Promise<EvalTaskResult> {
  const started = Date.now();
  const workspaceDir = await mkdtemp(join(tmpdir(), "byt-eval-"));
  let turns = 0;
  let usage: Usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
  let text = "";
  let error: string | undefined;
  let verifyOutput = "";
  try {
    if (task.fixture) await copyFixture(task.fixture, workspaceDir);
    if (task.setupScript) {
      const setup = await runScript(task.setupScript, workspaceDir, 60_000);
      if (setup.code !== 0) {
        return failure(task, started, `setup failed (exit ${setup.code}): ${setup.output}`);
      }
    }
    const workspace = new Workspace(workspaceDir);
    const gate = new PermissionGate({ mode: "yolo" });
    const registry = createDefaultRegistry();
    const events = runAgent({
      provider: options.provider,
      model: options.model,
      systemPrompt: buildSystemPrompt({ workspace: workspace.root, mode: "yolo" }),
      userMessage: task.prompt,
      registry,
      gate,
      workspace,
      maxTurns: options.maxTurns ?? 30,
      maxTokens: options.maxTokens,
      temperature: options.temperature,
      signal: options.signal,
      contextWindow: options.contextWindow,
    });
    for await (const event of events) {
      if (event.type === "text_delta") text += event.text;
      else if (event.type === "turn") turns += 1;
      else if (event.type === "usage") {
        usage = {
          promptTokens: usage.promptTokens + event.usage.promptTokens,
          completionTokens: usage.completionTokens + event.usage.completionTokens,
          totalTokens: usage.totalTokens + event.usage.totalTokens,
        };
      } else if (event.type === "error") {
        error = event.error.message;
      }
    }
    if (error) return failure(task, started, error, { turns, usage, text });
    const verify = await runScript(task.verifyScript, workspaceDir, 60_000);
    verifyOutput = verify.output;
    return {
      name: task.name,
      passed: verify.code === 0,
      turns,
      usage,
      durationMs: Date.now() - started,
      text,
      verifyOutput,
      ...(verify.code === 0 ? {} : { error: `verify failed (exit ${verify.code})` }),
    };
  } catch (caught) {
    return failure(task, started, caught instanceof Error ? caught.message : String(caught), {
      turns,
      usage,
      text,
      verifyOutput,
    });
  } finally {
    await rm(workspaceDir, { recursive: true, force: true });
  }
}

export async function runEvalSuite(tasks: EvalTask[], options: EvalRunOptions): Promise<EvalReport> {
  const started = Date.now();
  const results: EvalTaskResult[] = new Array(tasks.length);
  const workers = Math.max(1, Math.min(options.concurrency ?? 1, tasks.length));
  let next = 0;
  if (workers === 1) {
    for (const task of tasks) results[next++] = await runEvalTask(task, options);
  } else {
    const runWorker = async (): Promise<void> => {
      while (true) {
        const index = next++;
        if (index >= tasks.length) return;
        results[index] = await runEvalTask(tasks[index]!, options);
      }
    };
    await Promise.all(Array.from({ length: workers }, () => runWorker()));
  }
  return {
    passed: results.filter((task) => task.passed).length,
    total: results.length,
    promptTokens: results.reduce((sum, task) => sum + task.usage.promptTokens, 0),
    completionTokens: results.reduce((sum, task) => sum + task.usage.completionTokens, 0),
    totalTokens: results.reduce((sum, task) => sum + task.usage.totalTokens, 0),
    durationMs: Date.now() - started,
    tasks: results,
  };
}

function failure(
  task: EvalTask,
  started: number,
  error: string,
  extra: { turns?: number; usage?: Usage; text?: string; verifyOutput?: string } = {},
): EvalTaskResult {
  return {
    name: task.name,
    passed: false,
    turns: extra.turns ?? 0,
    usage: extra.usage ?? { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
    durationMs: Date.now() - started,
    text: extra.text ?? "",
    verifyOutput: extra.verifyOutput ?? "",
    error,
  };
}

async function copyFixture(source: string, target: string): Promise<void> {
  const entries = await readdir(source, { withFileTypes: true });
  for (const entry of entries) {
    await cp(join(source, entry.name), join(target, entry.name), { recursive: true });
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

function runScript(script: string, cwd: string, timeoutMs: number): Promise<{ code: number; output: string }> {
  return new Promise((resolvePromise) => {
    const child = spawn("bash", [script], { cwd, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
    }, timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString();
      if (output.length > 20_000) output = output.slice(-20_000);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      output += chunk.toString();
      if (output.length > 20_000) output = output.slice(-20_000);
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      resolvePromise({ code: 1, output: error.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolvePromise({ code: code ?? 1, output });
    });
  });
}
