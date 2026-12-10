import assert from "node:assert/strict";
import { test } from "node:test";
import { createTempWorkspace } from "../test-helpers.js";
import { runShell } from "./shell.js";

test("runs a command and reports stdout and exit code", async () => {
  const temp = await createTempWorkspace();
  try {
    const output = await runShell("printf hi", temp.root, 5000, new AbortController().signal);
    assert.match(output, /exit code: 0/);
    assert.match(output, /stdout:\nhi/);
  } finally {
    await temp.cleanup();
  }
});

test("reports stderr and a non-zero exit code", async () => {
  const temp = await createTempWorkspace();
  try {
    const output = await runShell(
      "printf oops >&2; exit 3",
      temp.root,
      5000,
      new AbortController().signal,
    );
    assert.match(output, /exit code: 3/);
    assert.match(output, /stderr:\noops/);
  } finally {
    await temp.cleanup();
  }
});

test("kills a command that exceeds its timeout", async () => {
  const temp = await createTempWorkspace();
  try {
    const started = Date.now();
    const output = await runShell("sleep 5", temp.root, 50, new AbortController().signal);
    assert.match(output, /timed out after 50ms/);
    assert.ok(Date.now() - started < 4000, "timeout should not wait for the full sleep");
  } finally {
    await temp.cleanup();
  }
});

test("rejects when the signal is already aborted", async () => {
  const temp = await createTempWorkspace();
  try {
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(
      runShell("echo never", temp.root, 5000, controller.signal),
      (error: unknown) => error instanceof Error && error.name === "AbortError",
    );
  } finally {
    await temp.cleanup();
  }
});
