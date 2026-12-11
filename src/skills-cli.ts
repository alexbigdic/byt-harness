import { join, resolve } from "node:path";
import { discoverSkills, type Skill } from "./skills.js";

function skillLines(skills: Skill[], workspace: string): string[] {
  const lines = [`Skills for ${workspace}`];
  if (skills.length === 0) {
    lines.push("", "No active skills.");
    lines.push("Add .byt/skills/<name>/SKILL.md or run a repeated workflow to create a draft.");
    return lines;
  }
  for (const skill of skills) {
    lines.push("", `${skill.name} (${skill.source})`, `  ${skill.description}`, `  ${skill.dir}`);
  }
  return lines;
}

export async function skillsMain(argv: string[]): Promise<number> {
  let json = false;
  let workspace = process.cwd();
  const args = [...argv];
  if (args[0] === "list") args.shift();
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (arg === "--json") json = true;
    else if (arg === "-C" || arg === "--workspace") {
      const value = args[++index];
      if (!value) {
        process.stderr.write("byt: skills requires a directory after --workspace\n");
        return 2;
      }
      workspace = resolve(value);
    } else if (arg === "-h" || arg === "--help") {
      process.stdout.write(
        "Usage: byt skills [list] [-C <dir>] [--json]\n\nList active skills. Drafts are not active.\n",
      );
      return 0;
    } else {
      process.stderr.write(`byt: unknown skills option: ${arg}\n`);
      return 2;
    }
  }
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
    return 0;
  }
  process.stdout.write(`${skillLines(discovered.skills, workspace).join("\n")}\n`);
  return 0;
}

export function skillsRoot(workspace: string): string {
  return join(workspace, ".byt", "skills");
}
