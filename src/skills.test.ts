import { strict as assert } from "node:assert";
import { test } from "node:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { buildSystemPrompt } from "./agent/prompt.js";
import {
  createUseSkillTool,
  discoverSkills,
  parseSkillMarkdown,
  skillCatalog,
} from "./skills.js";
import { createDefaultRegistry } from "./tools/index.js";
import type { ToolContext } from "./tools/types.js";
import { createTempWorkspace } from "./test-helpers.js";

const valid = `---
name: demo
description: Demo skill
---
## Steps
1. Do the thing.
`;

test("parseSkillMarkdown parses frontmatter and body", () => {
  const skill = parseSkillMarkdown(valid, "/tmp/demo", "workspace");
  assert.equal(skill.name, "demo");
  assert.equal(skill.description, "Demo skill");
  assert.match(skill.instructions, /Do the thing/);
});

test("parseSkillMarkdown rejects invalid metadata", () => {
  assert.throws(
    () => parseSkillMarkdown("no frontmatter", "/tmp/demo", "workspace"),
    /frontmatter/,
  );
  assert.throws(
    () =>
      parseSkillMarkdown(
        "---\nname: Demo\ndescription: bad\n---\nbody",
        "/tmp/demo",
        "workspace",
      ),
    /name/,
  );
  assert.throws(
    () => parseSkillMarkdown("---\nname: demo\n---\nbody", "/tmp/demo", "workspace"),
    /description/,
  );
});

test("discoverSkills prefers workspace skills and reports duplicates", async () => {
  const workspace = await createTempWorkspace();
  const home = await createTempWorkspace();
  try {
    await mkdir(join(workspace.root, ".byt", "skills", "demo"), { recursive: true });
    await writeFile(join(workspace.root, ".byt", "skills", "demo", "SKILL.md"), valid);
    await mkdir(join(home.root, ".byt-harness", "skills", "demo"), { recursive: true });
    await writeFile(
      join(home.root, ".byt-harness", "skills", "demo", "SKILL.md"),
      valid.replace("Demo skill", "Global demo"),
    );
    await mkdir(join(home.root, ".byt-harness", "skills", "global-only"), {
      recursive: true,
    });
    await writeFile(
      join(home.root, ".byt-harness", "skills", "global-only", "SKILL.md"),
      valid.replaceAll("demo", "global-only").replace("Demo skill", "Global only"),
    );

    const discovered = await discoverSkills({ workspace: workspace.root, home: home.root });
    assert.equal(discovered.skills.length, 2);
    const demo = discovered.skills.find((skill) => skill.name === "demo");
    assert.equal(demo?.source, "workspace");
    assert.equal(demo?.description, "Demo skill");
    assert.ok(discovered.warnings.some((warning) => warning.includes("duplicate")));
  } finally {
    await workspace.cleanup();
    await home.cleanup();
  }
});

test("use_skill returns instructions and lists unknown names", async () => {
  const skill = parseSkillMarkdown(valid, "/tmp/demo", "workspace");
  const tool = createUseSkillTool([skill]);
  const ctx = {} as ToolContext;
  const output = await tool.execute({ name: "demo" }, ctx);
  assert.match(output, /# Skill: demo/);
  assert.match(output, /Do the thing/);
  await assert.rejects(() => tool.execute({ name: "missing" }, ctx), /Unknown skill/);
});

test("skill catalog and prompt expose only names and descriptions", () => {
  const skill = parseSkillMarkdown(valid, "/tmp/demo", "workspace");
  assert.match(skillCatalog([skill]), /demo: Demo skill/);
  assert.doesNotMatch(skillCatalog([skill]), /Do the thing/);
  const prompt = buildSystemPrompt({ workspace: "/tmp/workspace", mode: "ask", skills: [skill] });
  assert.match(prompt, /Available skills:/);
  assert.match(prompt, /use_skill\(name\)/);
  assert.doesNotMatch(prompt, /Do the thing/);
});

test("default registry registers use_skill only when skills exist", () => {
  assert.equal(createDefaultRegistry().list().some((tool) => tool.name === "use_skill"), false);
  const skill = parseSkillMarkdown(valid, "/tmp/demo", "workspace");
  const registry = createDefaultRegistry([skill]);
  assert.equal(registry.get("use_skill")?.readOnly, true);
});
