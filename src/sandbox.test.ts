import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { createSandboxPlan, sandboxAvailable } from "./sandbox.js";
import { createTempWorkspace } from "./test-helpers.js";
import { runShell } from "./tools/shell.js";

test("builds a seatbelt plan that denies network and sensitive home paths", () => {
  if (process.platform !== "darwin" || !sandboxAvailable()) return;
  const plan = createSandboxPlan("echo hi", process.cwd());
  assert.equal(plan.kind, "seatbelt");
  assert.match(plan.args[1] ?? "", /\(deny network\*\)/);
  assert.match(plan.args[1] ?? "", /\.ssh/);
  assert.match(plan.args[1] ?? "", /file-write\*/);
});

test("seatbelt allows workspace writes but denies home escapes", async () => {
  if (process.platform !== "darwin" || !sandboxAvailable()) return;
  const workspace = await createTempWorkspace();
  const home = await createTempWorkspace();
  const previousHome = process.env.HOME;
  try {
    await writeFile(join(home.root, ".ssh", "secret"), "top-secret", "utf8").catch(async () => {
      const { mkdir } = await import("node:fs/promises");
      await mkdir(join(home.root, ".ssh"), { recursive: true });
      await writeFile(join(home.root, ".ssh", "secret"), "top-secret", "utf8");
    });
    process.env.HOME = home.root;
    const output = await runShell(
      "printf hi > inside.txt; cat inside.txt; cat \"$HOME/.ssh/secret\" 2>&1; touch \"$HOME/escape\" 2>&1",
      workspace.root,
      5000,
      new AbortController().signal,
    );
    assert.match(output, /\[sandbox: seatbelt\]/);
    assert.match(output, /hi/);
    assert.match(output, /Operation not permitted/);
    assert.match(output, /\.ssh\/secret/);
  } finally {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    await workspace.cleanup();
    await home.cleanup();
  }
});

test("seatbelt permits /private realpath resolution", async () => {
  if (process.platform !== "darwin" || !sandboxAvailable()) return;
  const workspace = await createTempWorkspace();
  try {
    const output = await runShell(
      "node -e \"console.log(require('node:fs').realpathSync('/private'))\"",
      workspace.root,
      5000,
      new AbortController().signal,
    );
    assert.match(output, /exit code: 0/);
    assert.match(output, /\/private/);
  } finally {
    await workspace.cleanup();
  }
});

test("seatbelt denies network access", async () => {
  if (process.platform !== "darwin" || !sandboxAvailable() || !existsSync("/usr/bin/curl")) return;
  const server = createServer((socket) => socket.end("ok"));
  const workspace = await createTempWorkspace();
  try {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const output = await runShell(
      `curl -sS --max-time 2 http://127.0.0.1:${address.port}/`,
      workspace.root,
      5000,
      new AbortController().signal,
    );
    assert.match(output, /exit code: [1-9]/);
    assert.doesNotMatch(output, /stdout:\nok/);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await workspace.cleanup();
  }
});
