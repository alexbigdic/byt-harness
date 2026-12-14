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
      --repeat <n>         Run the whole suite n times (default 1)
  -j, --jobs <n>           Run n tasks in parallel (default 1)
      --list               List discovered tasks and exit
      --no-sandbox         Disable the OS command sandbox (dangerous)
      --json               Emit the report as JSON
  -h, --help               Show this help
`;

export async function evalMain(argv: string[]): Promise<number> {
  let evalsDir = "evals/tasks";
  const selected: string[] = [];
  let json = false;
  let maxTurns = 30;
  let repeat = 1;
  let jobs = 1;
  let list = false;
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
      case "--repeat": {
        const value = take();
        if (!value || !/^\d+$/.test(value) || Number(value) <= 0) {
          return evalError("--repeat requires a positive integer");
        }
        repeat = Number(value);
        break;
      }
      case "--jobs":
      case "-j": {
        const value = take();
        if (!value || !/^\d+$/.test(value) || Number(value) <= 0) {
          return evalError("--jobs requires a positive integer");
        }
        jobs = Number(value);
        break;
      }
      case "--list":
        list = true;
        break;
      case "--no-sandbox":
        process.env.BYT_SANDBOX = "off";
        break;
      case "--json":
        json = true;
        break;
      default:
        return evalError(`Unknown option: ${arg}`);
    }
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
  if (list) {
    for (const task of tasks) process.stdout.write(`${task.name}\n`);
    return 0;
  }

  let config;
  try {
    config = loadConfig({ overrides });
    requireApiKeyForRemote(config);
  } catch (error) {
    process.stderr.write(`byt eval: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }

  const reports: EvalReport[] = [];
  for (let i = 0; i < repeat; i += 1) {
    const provider = new OpenAIProvider({
      baseUrl: config.baseUrl,
      apiKey: config.apiKey,
      extraHeaders: openCodeSessionHeaders(config.baseUrl, randomUUID()),
    });
    reports.push(await runEvalSuite(tasks, {
      provider,
      model: config.model,
      maxTurns,
      maxTokens: config.maxTokens,
      temperature: config.temperature,
      contextWindow: config.contextWindow,
      concurrency: jobs,
    }));
  }

  if (json) {
    if (repeat === 1) {
      process.stdout.write(`${JSON.stringify(reports[0])}\n`);
    } else {
      process.stdout.write(`${JSON.stringify({
        repeat,
        runs: reports,
        aggregate: aggregateReports(reports),
      })}\n`);
    }
  } else if (repeat === 1) {
    printReport(reports[0]!);
  } else {
    printRepeatReport(reports);
  }
  return reports.every((report) => report.passed === report.total) ? 0 : 1;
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

interface AggregateTask {
  name: string;
  runs: number;
  passes: number;
  passRate: number;
  avgTurns: number;
  avgTokens: number;
  avgDurationMs: number;
}

function aggregateReports(reports: EvalReport[]): {
  passed: number;
  total: number;
  tasks: AggregateTask[];
} {
  const names = reports[0]?.tasks.map((task) => task.name) ?? [];
  const tasks = names.map((name) => {
    const attempts = reports.flatMap((report) => report.tasks.filter((task) => task.name === name));
    const runs = attempts.length;
    const passes = attempts.filter((task) => task.passed).length;
    return {
      name,
      runs,
      passes,
      passRate: runs === 0 ? 0 : passes / runs,
      avgTurns: average(attempts.map((task) => task.turns)),
      avgTokens: average(attempts.map((task) => task.usage.totalTokens)),
      avgDurationMs: average(attempts.map((task) => task.durationMs)),
    };
  });
  return {
    passed: reports.reduce((sum, report) => sum + report.passed, 0),
    total: reports.reduce((sum, report) => sum + report.total, 0),
    tasks,
  };
}

function average(values: number[]): number {
  if (values.length === 0) return 0;
  return Math.round(values.reduce((sum, value) => sum + value, 0) / values.length);
}

function printRepeatReport(reports: EvalReport[]): void {
  const aggregate = aggregateReports(reports);
  for (const task of aggregate.tasks) {
    process.stdout.write(
      `${task.passes}/${task.runs} ${task.name}  ` +
        `avg ${task.avgTurns} turns  ${task.avgTokens} tokens  ${(task.avgDurationMs / 1000).toFixed(1)}s\n`,
    );
  }
  const percent = aggregate.total === 0 ? 0 : Math.round((aggregate.passed / aggregate.total) * 100);
  process.stdout.write(
    `\n${aggregate.passed}/${aggregate.total} attempts passed (${percent}%) over ${reports.length} run(s)\n`,
  );
}
