import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parseArgs } from "./args.js";

test("parses a prompt and flags", () => {
  const parsed = parseArgs([
    "--model",
    "m1",
    "--base-url=https://example.com/v1",
    "--max-tokens",
    "128",
    "--temperature",
    "0.2",
    "-p",
    "say",
    "hi",
  ]);
  assert.equal(parsed.kind, "run");
  if (parsed.kind !== "run") return;
  assert.equal(parsed.prompt, "say hi");
  assert.equal(parsed.print, true);
  assert.deepEqual(parsed.overrides, {
    model: "m1",
    baseUrl: "https://example.com/v1",
    maxTokens: 128,
    temperature: 0.2,
  });
});

test("supports -- to end flag parsing", () => {
  const parsed = parseArgs(["--", "--not-a-flag"]);
  assert.equal(parsed.kind, "run");
  if (parsed.kind !== "run") return;
  assert.equal(parsed.prompt, "--not-a-flag");
});

test("rejects missing and invalid values", () => {
  assert.deepEqual(parseArgs(["--model"]), { kind: "error", message: "Missing value for --model" });
  assert.equal(parseArgs(["--max-tokens", "0"]).kind, "error");
  assert.equal(parseArgs(["--temperature", "9"]).kind, "error");
  assert.equal(parseArgs(["--what"]).kind, "error");
});

test("parses harness options", () => {
  const parsed = parseArgs([
    "--read-only",
    "-C",
    "sub",
    "--allow",
    "run_command:pnpm test",
    "--allow",
    "write_file:src/*",
    "--max-turns",
    "3",
    "--trace",
    "run.jsonl",
    "hi",
  ]);
  assert.equal(parsed.kind, "run");
  if (parsed.kind !== "run") return;
  assert.equal(parsed.workspace, "sub");
  assert.equal(parsed.permissionMode, "read-only");
  assert.deepEqual(parsed.allow, ["run_command:pnpm test", "write_file:src/*"]);
  assert.equal(parsed.maxTurns, 3);
  assert.equal(parsed.trace, "run.jsonl");
});

test("parses yolo mode and rejects conflicting modes", () => {
  const yolo = parseArgs(["--yolo", "hi"]);
  assert.equal(yolo.kind, "run");
  if (yolo.kind === "run") assert.equal(yolo.permissionMode, "yolo");
  assert.equal(parseArgs(["--yolo", "--read-only", "hi"]).kind, "error");
  assert.equal(parseArgs(["--read-only", "--yolo", "hi"]).kind, "error");
});

test("validates harness numeric options", () => {
  assert.equal(parseArgs(["--max-turns", "0", "hi"]).kind, "error");
  assert.equal(parseArgs(["--max-turns", "x", "hi"]).kind, "error");
  assert.equal(parseArgs(["--max-total-tokens", "0", "hi"]).kind, "error");
  assert.equal(parseArgs(["--max-total-tokens", "x", "hi"]).kind, "error");
});

test("CLI prints help and version", () => {
  const help = spawnSync(process.execPath, ["--import", "tsx", "src/cli.ts", "--help"], {
    encoding: "utf8",
  });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /Usage:/);

  const version = spawnSync(process.execPath, ["--import", "tsx", "src/cli.ts", "--version"], {
    encoding: "utf8",
  });
  assert.equal(version.status, 0);
  assert.match(version.stdout.trim(), /^\d+\.\d+\.\d+/);
});

test("CLI fails clearly when OpenAI has no API key", () => {
  const result = spawnSync(
    process.execPath,
    ["--import", "tsx", "src/cli.ts", "--base-url", "https://api.openai.com/v1", "hi"],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        BYT_API_KEY: "",
        OPENAI_API_KEY: "",
        BYT_CONFIG_PATH: "/nonexistent/byt-config.json",
      },
    },
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /No API key configured/);
});

test("parses session, context, and replay options", () => {
  const run = parseArgs(["--continue", "--context-window", "32000", "--no-session", "hi"]);
  assert.equal(run.kind, "error"); // --continue with --no-session is rejected
  const resume = parseArgs(["--resume", "abc", "--context-window", "32000", "hi"]);
  assert.equal(resume.kind, "run");
  if (resume.kind === "run") {
    assert.equal(resume.resume, "abc");
    assert.equal(resume.contextWindow, 32000);
    assert.equal(resume.continueSession, false);
  }
  const replay = parseArgs(["--replay", "trace.jsonl"]);
  assert.deepEqual(replay, { kind: "replay", file: "trace.jsonl" });
});

test("parses tui mode", () => {
  const tui = parseArgs(["--tui", "hi"]);
  assert.equal(tui.kind, "run");
  if (tui.kind === "run") {
    assert.equal(tui.tui, true);
    assert.equal(tui.prompt, "hi");
  }
  assert.equal(parseArgs(["--tui", "--print", "hi"]).kind, "error");
  assert.equal(parseArgs(["--tui", "--json", "hi"]).kind, "error");
  assert.equal(parseArgs(["--tui", "--replay", "trace.jsonl"]).kind, "error");
});

test("parses plan and json modes", () => {
  const plan = parseArgs(["--plan", "hi"]);
  assert.equal(plan.kind, "run");
  if (plan.kind === "run") {
    assert.equal(plan.permissionMode, "plan");
    assert.equal(plan.json, false);
  }
  const json = parseArgs(["--json", "hi"]);
  assert.equal(json.kind, "run");
  if (json.kind === "run") assert.equal(json.json, true);
  assert.equal(parseArgs(["--plan", "--yolo", "hi"]).kind, "error");
  assert.equal(parseArgs(["--plan", "--read-only", "hi"]).kind, "error");
  assert.equal(parseArgs(["--json", "--replay", "trace.jsonl"]).kind, "error");
  const plugins = parseArgs(["--plugin", "a.mjs", "--plugin", "b.mjs", "hi"]);
  assert.equal(plugins.kind, "run");
  if (plugins.kind === "run") assert.deepEqual(plugins.plugins, ["a.mjs", "b.mjs"]);
});

test("rejects conflicting session and replay flags", () => {
  assert.equal(parseArgs(["--resume", "a", "--continue", "hi"]).kind, "error");
  assert.equal(parseArgs(["--replay", "t.jsonl", "prompt"]).kind, "error");
  assert.equal(parseArgs(["--context-window", "0", "hi"]).kind, "error");
  assert.equal(parseArgs(["--context-window", "x", "hi"]).kind, "error");
});

test("CLI replays a trace without an API key", () => {
  const dir = mkdtempSync(join(tmpdir(), "byt-cli-replay-"));
  try {
    const trace = join(dir, "trace.jsonl");
    writeFileSync(
      trace,
      `${JSON.stringify({ type: "assistant", content: "replayed text", tool_calls: [] })}\n`,
      "utf8",
    );
    const result = spawnSync(process.execPath, ["--import", "tsx", "src/cli.ts", "--replay", trace], {
      encoding: "utf8",
      env: {
        ...process.env,
        BYT_API_KEY: "",
        OPENAI_API_KEY: "",
        BYT_CONFIG_PATH: "/nonexistent/byt-config.json",
      },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /replayed text/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("parses repeatable MCP servers and a config path", () => {
  const parsed = parseArgs([
    "--mcp", "a=node a.mjs",
    "--mcp", "b=node b.mjs",
    "--mcp-config", "mcp.json",
    "hi",
  ]);
  assert.equal(parsed.kind, "run");
  if (parsed.kind === "run") {
    assert.deepEqual(parsed.mcp, ["a=node a.mjs", "b=node b.mjs"]);
    assert.equal(parsed.mcpConfig, "mcp.json");
  }
});


test("collects repeatable --image flags", () => {
  const parsed = parseArgs(["--image", "a.png", "--image", "b.jpg", "describe"]);
  assert.equal(parsed.kind, "run");
  if (parsed.kind !== "run") return;
  assert.deepEqual(parsed.images, ["a.png", "b.jpg"]);
  assert.equal(parseArgs(["--image"]).kind, "error");
});
