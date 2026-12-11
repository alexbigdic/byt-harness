import { resolve } from "node:path";
import { discoverSkills, type Skill } from "./skills.js";
import {
  approveDraft,
  listDrafts,
  readDraft,
  rejectDraft,
} from "./skills-drafts.js";

const HELP = `Usage: byt skills <command> [-C <dir>] [--json]

Commands:
  list                 List active skills
  drafts               List pending drafts
  diff <name>          Show a draft's SKILL.md
  approve <name>       Move a draft into active skills
  reject <name>        Delete a draft
`;

function skillLines(skills: Skill[], workspace: string): string[] {
  const lines = [`Skills for ${workspace}`];
  if (skills.length === 0) {
    lines.push("", "No active skills.");
    lines.push("Add .byt/skills/<name>/SKILL.md or run `byt learn` to create a draft.");
    return lines;
  }
  for (const skill of skills) {
    lines.push("", `${skill.name} (${skill.source})`, `  ${skill.description}`, `  ${skill.dir}`);
  }
  return lines;
}

interface Parsed {
  command: string;
  target?: string;
  workspace: string;
  json: boolean;
}

function parse(argv: string[]): Parsed | { error: string } | { help: true } {
  const args = [...argv];
  let command = "list";
  if (args[0] && !args[0].startsWith("-")) command = args.shift()!;
  let workspace = process.cwd();
  let json = false;
  const positionals: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (arg === "-h" || arg === "--help") return { help: true };
    if (arg === "--json") json = true;
    else if (arg === "-C" || arg === "--workspace") {
      const value = args[++index];
      if (!value) return { error: `${arg} requires a directory` };
      workspace = resolve(value);
    } else if (arg.startsWith("-")) return { error: `unknown skills option: ${arg}` };
    else positionals.push(arg);
  }
  if (!["list", "drafts", "diff", "approve", "reject"].includes(command)) {
    return { error: `unknown skills command: ${command}` };
  }
  if (positionals.length > 1) return { error: "expected at most one skill name" };
  if (["diff", "approve", "reject"].includes(command) && positionals.length !== 1) {
    return { error: `skills ${command} requires a skill name` };
  }
  return { command, target: positionals[0], workspace, json };
}

export async function skillsMain(argv: string[]): Promise<number> {
  const parsed = parse(argv);
  if ("help" in parsed) {
    process.stdout.write(HELP);
    return 0;
  }
  if ("error" in parsed) {
    process.stderr.write(`byt: ${parsed.error}\n`);
    return 2;
  }
  const { command, target, workspace, json } = parsed;
  if (command === "list") {
    const discovered = await discoverSkills({ workspace });
    for (const warning of discovered.warnings) {
      process.stderr.write(`byt: skill warning: ${warning}\n`);
    }
    if (json) {
      process.stdout.write(
        `${JSON.stringify(
          {
            workspace,
            skills: discovered.skills.map(({ name, description, source, dir }) => ({
              name,
              description,
              source,
              dir,
            })),
          },
          null,
          2,
        )}\n`,
      );
    } else {
      process.stdout.write(`${skillLines(discovered.skills, workspace).join("\n")}\n`);
    }
    return 0;
  }
  if (command === "drafts") {
    const discovered = await listDrafts(workspace);
    for (const warning of discovered.warnings) {
      process.stderr.write(`byt: draft warning: ${warning}\n`);
    }
    if (json) {
      process.stdout.write(`${JSON.stringify({ workspace, drafts: discovered.drafts }, null, 2)}\n`);
      return 0;
    }
    if (discovered.drafts.length === 0) {
      process.stdout.write("No pending skill drafts.\n");
      return 0;
    }
    process.stdout.write(`Drafts for ${workspace}\n`);
    for (const draft of discovered.drafts) {
      process.stdout.write(
        `\n${draft.name} (${draft.confidence})\n  ${draft.description}\n  sessions: ${
          draft.sourceSessions.join(", ") || "unknown"
        }\n  ${draft.dir}\n`,
      );
    }
    return 0;
  }
  if (!target) {
    process.stderr.write("byt: missing skill name\n");
    return 2;
  }
  if (command === "diff") {
    const { raw } = await readDraft(workspace, target);
    process.stdout.write(raw.endsWith("\n") ? raw : `${raw}\n`);
    return 0;
  }
  if (command === "approve") {
    const skill = await approveDraft(workspace, target);
    process.stdout.write(`Approved ${skill.name} -> ${skill.dir}\n`);
    return 0;
  }
  await rejectDraft(workspace, target);
  process.stdout.write(`Rejected ${target}\n`);
  return 0;
}
