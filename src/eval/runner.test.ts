import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ScriptedProvider } from "../test-helpers.js";
import { discoverEvalTasks, runEvalSuite } from "./runner.js";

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
