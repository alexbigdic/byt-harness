import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { HookRunner, loadHooks, matcherMatches, type LoadedHooks } from "./hooks.js";
import { createTempWorkspace } from "./test-helpers.js";

test("matcher globs match tool names", () => {
  assert.equal(matcherMatches(undefined, "read_file"), true);
  assert.equal(matcherMatches("*", "anything"), true);
  assert.equal(matcherMatches("write_*", "write_file"), true);
  assert.equal(matcherMatches("write_*", "read_file"), false);
  assert.equal(matcherMatches("run_command", "run_command"), true);
  assert.equal(matcherMatches("run_command", "run_command2"), false);
  assert.equal(matcherMatches("a?c", "abc"), true);
});

test("loads global hooks and only trusted workspace hooks", async () => {
  const workspace = await createTempWorkspace();
  const home = await createTempWorkspace();
  try {
    await (await import("node:fs/promises")).mkdir(join(home.root, ".byt-harness"), { recursive: true });
    await writeFile(
      join(home.root, ".byt-harness", "hooks.json"),
      JSON.stringify({ preToolUse: [{ matcher: "run_command", command: "echo global" }] }),
    );
    await (await import("node:fs/promises")).mkdir(join(workspace.root, ".byt"), { recursive: true });
    await writeFile(
      join(workspace.root, ".byt", "hooks.json"),
      JSON.stringify({ hooks: { postToolUse: [{ command: "echo local" }] } }),
    );

    const untrusted = await loadHooks({ workspace: workspace.root, home: home.root, allowWorkspaceHooks: false });
    assert.equal((untrusted.hooks.preToolUse ?? []).length, 1);
    assert.equal(untrusted.hooks.postToolUse, undefined);
    assert.ok(untrusted.warnings.some((warning) => warning.includes("--allow-workspace-hooks")));

    const trusted = await loadHooks({ workspace: workspace.root, home: home.root, allowWorkspaceHooks: true });
    assert.equal((trusted.hooks.postToolUse ?? []).length, 1);
    assert.equal(trusted.sources.length, 2);

    await writeFile(join(home.root, ".byt-harness", "hooks.json"), "{broken");
    const broken = await loadHooks({ workspace: workspace.root, home: home.root });
    assert.ok(broken.warnings.some((warning) => warning.includes("invalid JSON")));
  } finally {
    await workspace.cleanup();
    await home.cleanup();
  }
});

test("runs hooks with the tool environment and blocks on exit code 2", async () => {
  const workspace = await createTempWorkspace();
  try {
    const loaded = {
      warnings: [],
      sources: [],
      hooks: {
        preToolUse: [
          { matcher: "write_*", command: 'printf "%s" "$BYT_TOOL_NAME:$BYT_HOOK_EVENT" > hook-env.txt' },
          { matcher: "run_command", command: "exit 1" },
          { matcher: "write_*", command: "echo refuse this >&2; exit 2" },
        ],
        postToolUse: [{ command: 'printf "%s" "$BYT_TOOL_OK:$BYT_TOOL_RESULT" > post.txt' }],
      },
    } satisfies LoadedHooks;
    const runner = new HookRunner(loaded, {
      workspace: workspace.root,
      signal: new AbortController().signal,
    });

    const pre = await runner.run("preToolUse", { tool: "write_file", input: { path: "a" }, callId: "c1" });
    assert.equal(pre.blocked, true);
    assert.match(pre.reason ?? "", /refuse this/);
    assert.equal(pre.results.length, 2);
    assert.equal(await readFile(join(workspace.root, "hook-env.txt"), "utf8"), "write_file:preToolUse");

    const post = await runner.run("postToolUse", {
      tool: "write_file",
      input: {},
      callId: "c1",
      result: { ok: true, content: "wrote 3 bytes" },
    });
    assert.equal(post.blocked, false);
    assert.equal(await readFile(join(workspace.root, "post.txt"), "utf8"), "1:wrote 3 bytes");

    const nonBlocking = await runner.run("preToolUse", { tool: "run_command", input: {}, callId: "c2" });
    assert.equal(nonBlocking.blocked, false);
    assert.equal(nonBlocking.results[0]!.code, 1);
  } finally {
    await workspace.cleanup();
  }
});
