import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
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
