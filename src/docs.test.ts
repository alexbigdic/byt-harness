import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { HELP } from "./args.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DOCS = ["README.md", "README.zh-CN.md", "CHANGELOG.md", "CONTRIBUTING.md", "SECURITY.md"];

function read(name: string): string {
  return readFileSync(join(ROOT, name), "utf8");
}

/** Only commands written as code (inline or fenced) are treated as subcommands. */
function commandText(markdown: string): string {
  const fenced = [...markdown.matchAll(/```[\s\S]*?```/g)].map((match) => match[0]);
  const inline = [...markdown.matchAll(/`[^`\n]+`/g)].map((match) => match[0]);
  return [...fenced, ...inline].join("\n");
}

test("every documented byt subcommand exists in --help", () => {
  const documented = new Set<string>();
  for (const name of DOCS) {
    if (!existsSync(join(ROOT, name))) continue;
    for (const match of commandText(read(name)).matchAll(/\bbyt ([a-z][a-z-]*)/g)) {
      documented.add(match[1]!);
    }
  }
  assert.ok(documented.size > 0, "no commands were found in the docs");
  const supported = new Set(
    ["eval", "serve", "mcp-serve", "skills", "learn", "doctor", "init", "export", "sessions", "memory", "acp", "undo", "commands", "hooks"],
  );
  for (const command of documented) {
    assert.ok(supported.has(command), `documented subcommand is not implemented: byt ${command}`);
    assert.match(HELP, new RegExp(`byt ${command.replace("-", "\\-")}\\b`), `byt ${command} missing from --help`);
  }
});

test("relative Markdown links in the docs resolve", () => {
  for (const name of DOCS) {
    if (!existsSync(join(ROOT, name))) continue;
    const text = read(name);
    for (const match of text.matchAll(/\]\((\.[^)\s]*)\)/g)) {
      const target = match[1]!.split("#")[0];
      if (!target) continue;
      assert.ok(
        existsSync(resolve(ROOT, target)),
        `${name} links to a missing file: ${match[1]}`,
      );
    }
  }
});

test("the changelog covers the current version", () => {
  const { version } = JSON.parse(read("package.json")) as { version: string };
  assert.match(read("CHANGELOG.md"), new RegExp(`^## \\[${version.replace(/\./g, "\\.")}\\]`, "m"));
});

test("the Chinese README is kept alongside the English one", () => {
  assert.ok(existsSync(join(ROOT, "README.zh-CN.md")));
  assert.match(read("README.zh-CN.md"), /byt-harness/);
  assert.match(read("README.md"), /README\.zh-CN\.md/);
});
