import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { loadConfig, requireApiKeyForRemote, type ConfigOverrides } from "../config.js";
import { openCodeSessionHeaders, OpenAIProvider } from "../providers/openai.js";
import { discoverEvalTasks, runEvalSuite, type EvalReport } from "./runner.js";

const EVAL_HELP = `Usage: byt eval [options]

Run evaluation tasks from <dir>/<task>/{task.md,verify.sh,setup.sh,workspace/}.

Options:
      --evals-dir <dir>    Task directory (default: evals/tasks)
      --task <name>        Run one task (repeatable)
      --model <name>       Model name
      --base-url <url>     OpenAI-compatible API base URL
      --api-key <key>      API key (prefer BYT_API_KEY)
      --max-turns <n>      Maximum model turns per task (default 30)
      --json               Emit the report as JSON
  -h, --help               Show this help
`;

export async function evalMain(argv: string[]): Promise<number> {
  let evalsDir = "evals/tasks";
  const selected: string[] = [];
  let json = false;
  let maxTurns = 30;
  const overrides: ConfigOverrides = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    const take = (): string | undefined => {
      i += 1;
      return argv[i];
    };
    switch (arg) {
      case "-h":
      case "--help":
        process.stdout.write(EVAL_HELP);
        return 0;
      case "--evals-dir": {
        const value = take();
        if (!value) return evalError("--evals-dir requires a value");
        evalsDir = value;
        break;
      }
      case "--task": {
        const value = take();
        if (!value) return evalError("--task requires a value");
        selected.push(value);
        break;
      }
      case "--model": {
        const value = take();
        if (!value) return evalError("--model requires a value");
        overrides.model = value;
        break;
      }
      case "--base-url": {
        const value = take();
        if (!value) return evalError("--base-url requires a value");
        overrides.baseUrl = value;
        break;
      }
      case "--api-key": {
        const value = take();
        if (!value) return evalError("--api-key requires a value");
        overrides.apiKey = value;
        break;
      }
      case "--max-turns": {
        const value = take();
        if (!value || !/^\d+$/.test(value) || Number(value) <= 0) {
          return evalError("--max-turns requires a positive integer");
        }
        maxTurns = Number(value);
        break;
      }
      case "--json":
        json = true;
        break;
      default:
        return evalError(`Unknown option: ${arg}`);
    }
  }

  let config;
  try {
    config = loadConfig({ overrides });
    requireApiKeyForRemote(config);
  } catch (error) {
    process.stderr.write(`byt eval: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }

  let tasks;
  try {
    tasks = await discoverEvalTasks(resolve(evalsDir));
  } catch (error) {
    process.stderr.write(`byt eval: cannot read ${evalsDir}: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
  if (selected.length > 0) {
    tasks = tasks.filter((task) => selected.includes(task.name));
  }
  if (tasks.length === 0) {
    process.stderr.write(`byt eval: no tasks found${selected.length ? ` matching ${selected.join(", ")}` : ""}\n`);
    return 1;
  }

  const provider = new OpenAIProvider({
    baseUrl: config.baseUrl,
    apiKey: config.apiKey,
    extraHeaders: openCodeSessionHeaders(config.baseUrl, randomUUID()),
  });
  const report = await runEvalSuite(tasks, {
    provider,
    model: config.model,
    maxTurns,
    maxTokens: config.maxTokens,
    temperature: config.temperature,
    contextWindow: config.contextWindow,
  });
  if (json) {
    process.stdout.write(`${JSON.stringify(report)}\n`);
  } else {
    printReport(report);
  }
  return report.passed === report.total ? 0 : 1;
}

function printReport(report: EvalReport): void {
  for (const task of report.tasks) {
    const mark = task.passed ? "✓" : "✗";
    const seconds = (task.durationMs / 1000).toFixed(1);
    process.stdout.write(
      `${mark} ${task.name}  ${task.turns} turns  ${task.usage.totalTokens} tokens  ${seconds}s\n`,
    );
    if (!task.passed && task.error) {
      process.stdout.write(`  ${task.error}\n`);
    }
  }
  const percent = report.total === 0 ? 0 : Math.round((report.passed / report.total) * 100);
  process.stdout.write(
    `\n${report.passed}/${report.total} passed (${percent}%)  ` +
      `${report.totalTokens} tokens  ${(report.durationMs / 1000).toFixed(1)}s\n`,
  );
}

function evalError(message: string): number {
  process.stderr.write(`byt eval: ${message}\nTry 'byt eval --help'.\n`);
  return 2;
}
