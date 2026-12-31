import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ScriptedProvider } from "../test-helpers.js";
import { aggregateEvalReports, discoverEvalTasks, runEvalSuite, type EvalReport } from "./runner.js";

test("discovers tasks and reports pass/fail with tokens", async () => {
  const root = await mkdtemp(join(tmpdir(), "byt-evals-"));
  try {
    const ok = join(root, "ok-task");
    await mkdir(ok);
    await writeFile(join(ok, "task.md"), "create the marker\n");
    await writeFile(join(ok, "setup.sh"), "echo hello > marker.txt\n");
    await writeFile(join(ok, "verify.sh"), "test \"$(cat marker.txt)\" = hello\n");

    const bad = join(root, "bad-task");
    await mkdir(bad);
    await writeFile(join(bad, "task.md"), "this one fails verification\n");
    await writeFile(join(bad, "verify.sh"), "echo nope; exit 7\n");

    const tasks = await discoverEvalTasks(root);
    assert.deepEqual(tasks.map((task) => task.name), ["bad-task", "ok-task"]);

    const provider = new ScriptedProvider([
      [
        { type: "text_delta", text: "bad done" },
        { type: "usage", usage: { promptTokens: 10, completionTokens: 2, totalTokens: 12 } },
        { type: "finish", reason: "stop" },
      ],
      [
        { type: "text_delta", text: "ok done" },
        { type: "usage", usage: { promptTokens: 20, completionTokens: 3, totalTokens: 23 } },
        { type: "finish", reason: "stop" },
      ],
    ]);
    const report = await runEvalSuite(tasks, {
      provider,
      model: "test-model",
      maxTurns: 3,
      contextWindow: 128000,
    });
    assert.equal(report.total, 2);
    assert.equal(report.passed, 1);
    assert.equal(report.totalTokens, 35);
    assert.equal(report.tasks[0]?.passed, false);
    assert.match(report.tasks[0]?.error ?? "", /verify failed/);
    assert.equal(report.tasks[1]?.passed, true);
    assert.equal(report.tasks[1]?.turns, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("concurrent runs keep results in task order", async () => {
  const root = await mkdtemp(join(tmpdir(), "byt-evals-"));
  try {
    for (const name of ["c-task", "a-task", "b-task"]) {
      const dir = join(root, name);
      await mkdir(dir);
      await writeFile(join(dir, "task.md"), `run ${name}\n`);
      await writeFile(join(dir, "verify.sh"), "exit 0\n");
    }
    const tasks = await discoverEvalTasks(root);
    const provider = new ScriptedProvider(
      tasks.map((task) => [
        { type: "text_delta", text: task.name },
        { type: "usage", usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 } },
        { type: "finish", reason: "stop" },
      ]),
    );
    const report = await runEvalSuite(tasks, {
      provider,
      model: "test-model",
      maxTurns: 2,
      concurrency: 3,
    });
    assert.deepEqual(
      report.tasks.map((task) => task.name),
      ["a-task", "b-task", "c-task"],
    );
    assert.equal(report.passed, 3);
    assert.equal(report.totalTokens, 6);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("follow-up prompts share workspace and continue the same conversation", async () => {
  const root = await mkdtemp(join(tmpdir(), "byt-evals-followup-"));
  try {
    const dir = join(root, "staged");
    await mkdir(dir);
    await writeFile(join(dir, "task.md"), "first stage\n");
    await writeFile(join(dir, "followup-1.md"), "second stage\n");
    await writeFile(join(dir, "followup-2.md"), "third stage\n");
    await writeFile(join(dir, "verify.sh"), "test -f staged-ok\n");
    const tasks = await discoverEvalTasks(root);
    assert.deepEqual(tasks[0]?.followups, ["second stage", "third stage"]);
    const provider = new ScriptedProvider([
      [
        { type: "text_delta", text: "one" },
        { type: "usage", usage: { promptTokens: 2, completionTokens: 1, totalTokens: 3 } },
        { type: "finish", reason: "stop" },
      ],
      [
        { type: "text_delta", text: "two" },
        { type: "usage", usage: { promptTokens: 4, completionTokens: 2, totalTokens: 6 } },
        { type: "finish", reason: "stop" },
      ],
      [
        { type: "text_delta", text: "three" },
        { type: "usage", usage: { promptTokens: 6, completionTokens: 3, totalTokens: 9 } },
        { type: "finish", reason: "stop" },
      ],
    ]);
    const report = await runEvalSuite(tasks, { provider, model: "test-model", maxTurns: 2 });
    assert.equal(report.total, 1);
    assert.equal(report.tasks[0]?.passed, false);
    assert.equal(report.tasks[0]?.text, "one\n\ntwo\n\nthree");
    assert.equal(report.tasks[0]?.turns, 3);
    assert.equal(report.tasks[0]?.usage.totalTokens, 18);
    assert.deepEqual(
      provider.requests.map((request) =>
        request.messages.map((message) =>
          message.role === "system" ? "system:System" : `${message.role}:${message.content}`,
        ),
      ),
      [
        ["system:System", "user:first stage"],
        ["system:System", "user:first stage", "assistant:one", "user:second stage"],
        [
          "system:System",
          "user:first stage",
          "assistant:one",
          "user:second stage",
          "assistant:two",
          "user:third stage",
        ],
      ],
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("aggregate reports expose pass rate and token/duration spread", () => {
  const makeTask = (
    name: string,
    passed: boolean,
    tokens: number,
    durationMs: number,
  ): EvalReport["tasks"][number] => ({
    name,
    passed,
    turns: 2,
    usage: { promptTokens: tokens - 1, completionTokens: 1, totalTokens: tokens },
    durationMs,
    text: "",
    verifyOutput: "",
  });
  const reports: EvalReport[] = [
    {
      passed: 1,
      total: 2,
      promptTokens: 28,
      completionTokens: 2,
      totalTokens: 30,
      durationMs: 300,
      tasks: [makeTask("a-task", true, 10, 100), makeTask("b-task", true, 20, 200)],
    },
    {
      passed: 1,
      total: 2,
      promptTokens: 68,
      completionTokens: 2,
      totalTokens: 70,
      durationMs: 700,
      tasks: [makeTask("a-task", false, 30, 300), makeTask("b-task", true, 40, 400)],
    },
  ];
  const aggregate = aggregateEvalReports(reports);
  assert.equal(aggregate.passed, 3);
  assert.equal(aggregate.total, 4);
  assert.equal(aggregate.passRate, 0.75);
  assert.equal(aggregate.avgTokens, 25);
  assert.equal(aggregate.stdDevTokens, 11);
  assert.equal(aggregate.avgDurationMs, 250);
  assert.equal(aggregate.stdDevDurationMs, 112);
  assert.deepEqual(aggregate.tasks[0], {
    name: "a-task",
    runs: 2,
    passes: 1,
    passRate: 0.5,
    avgTurns: 2,
    avgTokens: 20,
    avgDurationMs: 200,
    minTokens: 10,
    maxTokens: 30,
    stdDevTokens: 10,
    minDurationMs: 100,
    maxDurationMs: 300,
    stdDevDurationMs: 100,
  });
  assert.equal(aggregate.tasks[1]?.passRate, 1);
  assert.equal(aggregate.tasks[1]?.stdDevTokens, 10);
  assert.equal(aggregate.tasks[1]?.stdDevDurationMs, 100);
});
