import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { discoverCommands, expandCommand, matchCommand, parseCommandFile } from "./commands.js";
import { createTempWorkspace } from "./test-helpers.js";

test("parses optional frontmatter descriptions", () => {
  assert.deepEqual(parseCommandFile("---\ndescription: Review a file\n---\nPlease review $ARGUMENTS"), {
    description: "Review a file",
    body: "Please review $ARGUMENTS",
  });
  assert.deepEqual(parseCommandFile("plain body"), { description: "", body: "plain body" });
});

test("discovers workspace commands and lets them win over global ones", async () => {
  const workspace = await createTempWorkspace();
  const home = await createTempWorkspace();
  try {
    await mkdir(join(workspace.root, ".byt", "commands"), { recursive: true });
    await mkdir(join(home.root, ".byt-harness", "commands"), { recursive: true });
    await writeFile(join(workspace.root, ".byt", "commands", "review.md"), "---\ndescription: ws review\n---\nworkspace body");
    await writeFile(join(home.root, ".byt-harness", "commands", "review.md"), "global body");
    await writeFile(join(home.root, ".byt-harness", "commands", "commit.md"), "Write a commit message");
    await writeFile(join(home.root, ".byt-harness", "commands", "Bad Name.md"), "ignored");

    const discovered = await discoverCommands({ workspace: workspace.root, home: home.root });
    assert.deepEqual(discovered.commands.map((command) => command.name), ["commit", "review"]);
    const review = discovered.commands.find((command) => command.name === "review")!;
    assert.equal(review.scope, "workspace");
    assert.equal(review.description, "ws review");
    assert.equal(review.body, "workspace body");
    assert.ok(discovered.warnings.some((warning) => warning.includes("duplicate command")));
    assert.ok(discovered.warnings.some((warning) => warning.includes("lowercase")));
  } finally {
    await workspace.cleanup();
    await home.cleanup();
  }
});

test("matches commands only on an exact name with a boundary", () => {
  const commands = [
    { name: "review", description: "", body: "", file: "", scope: "workspace" as const },
  ];
  assert.deepEqual(matchCommand("/review src/a.ts", commands), {
    command: commands[0]!,
    args: "src/a.ts",
  });
  assert.equal(matchCommand("/review", commands)?.args, "");
  assert.equal(matchCommand("/reviewer src/a.ts", commands), undefined);
  assert.equal(matchCommand("review src/a.ts", commands), undefined);
});

test("expands placeholders or appends arguments", () => {
  const base = { name: "x", description: "", file: "", scope: "workspace" as const };
  assert.equal(
    expandCommand({ ...base, body: "Review $ARGUMENTS carefully" }, "src/a.ts"),
    "Review src/a.ts carefully",
  );
  assert.equal(
    expandCommand({ ...base, body: "Fix $1 in $2" }, "bug src/a.ts"),
    "Fix bug in src/a.ts",
  );
  assert.equal(expandCommand({ ...base, body: "Write a commit message" }, "for the parser"), "Write a commit message\n\nfor the parser");
  assert.equal(expandCommand({ ...base, body: "No args here" }, ""), "No args here");
  assert.equal(expandCommand({ ...base, body: "Fix $9" }, "one"), "Fix");
});
