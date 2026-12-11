import { lstat, readFile, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { ToolError, defineTool, type Tool } from "./tools/types.js";

export const MAX_SKILL_FILE_BYTES = 64 * 1024;
export const MAX_SKILLS = 50;
export const MAX_SKILL_DESCRIPTION = 300;

export type SkillSource = "workspace" | "global";

export interface Skill {
  name: string;
  description: string;
  instructions: string;
  dir: string;
  source: SkillSource;
}

export interface DiscoveredSkills {
  skills: Skill[];
  warnings: string[];
}

export class SkillError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SkillError";
  }
}

/**
 * Parse one SKILL.md. The format is intentionally tiny: a frontmatter block
 * with name/description, and a markdown body used only after use_skill.
 */
export function parseSkillMarkdown(raw: string, dir: string, source: SkillSource): Skill {
  const text = raw.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const match = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(text);
  if (!match) throw new SkillError("SKILL.md must start with a --- frontmatter block");
  const metaText = match[1] ?? "";
  const body = text.slice(match[0].length).trim();
  const fields = new Map<string, string>();
  for (const line of metaText.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const colon = trimmed.indexOf(":");
    if (colon <= 0) throw new SkillError(`invalid frontmatter line: ${trimmed}`);
    const key = trimmed.slice(0, colon).trim();
    let value = trimmed.slice(colon + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    fields.set(key, value);
  }
  const name = fields.get("name")?.trim() ?? "";
  const description = fields.get("description")?.trim() ?? "";
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(name)) {
    throw new SkillError("frontmatter name must be lowercase letters, digits, and hyphens (max 64)");
  }
  if (!description) throw new SkillError("frontmatter description is required");
  if (description.length > MAX_SKILL_DESCRIPTION) {
    throw new SkillError(`frontmatter description exceeds ${MAX_SKILL_DESCRIPTION} characters`);
  }
  if (!body) throw new SkillError("SKILL.md body is empty");
  return { name, description, instructions: body, dir, source };
}

/** Load one skill directory; rejects symlinked or oversized SKILL.md files. */
export async function loadSkillDirectory(
  dir: string,
  source: SkillSource,
): Promise<Skill> {
  const file = join(dir, "SKILL.md");
  const info = await lstat(file);
  if (!info.isFile()) throw new SkillError("SKILL.md must be a regular file");
  if (info.size > MAX_SKILL_FILE_BYTES) {
    throw new SkillError(`SKILL.md exceeds ${MAX_SKILL_FILE_BYTES} bytes`);
  }
  return parseSkillMarkdown(await readFile(file, "utf8"), dir, source);
}

/**
 * Discover workspace skills first, then global skills. Workspace definitions
 * win on name collisions; duplicate names within one root are reported.
 */
export async function discoverSkills(options: {
  workspace: string;
  home?: string;
  maxSkills?: number;
}): Promise<DiscoveredSkills> {
  const warnings: string[] = [];
  const skills: Skill[] = [];
  const seen = new Map<string, Skill>();
  const roots: Array<{ dir: string; source: SkillSource }> = [
    { dir: join(options.workspace, ".byt", "skills"), source: "workspace" },
    { dir: join(options.home ?? homedir(), ".byt-harness", "skills"), source: "global" },
  ];
  const maxSkills = options.maxSkills ?? MAX_SKILLS;
  for (const root of roots) {
    let entries;
    try {
      entries = await readdir(root.dir, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      warnings.push(`${root.dir}: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    for (const entry of entries) {
      if (skills.length >= maxSkills) {
        warnings.push(`skill limit ${maxSkills} reached; remaining skills ignored`);
        break;
      }
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const dir = join(root.dir, entry.name);
      try {
        const skill = await loadSkillDirectory(dir, root.source);
        const existing = seen.get(skill.name);
        if (existing) {
          warnings.push(
            `duplicate skill "${skill.name}" at ${dir}; keeping ${existing.dir}`,
          );
          continue;
        }
        seen.set(skill.name, skill);
        skills.push(skill);
      } catch (error) {
        warnings.push(`${dir}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
  skills.sort((a, b) => a.name.localeCompare(b.name));
  return { skills, warnings };
}

export function skillCatalog(skills: Skill[]): string {
  if (skills.length === 0) return "";
  return [
    "Available skills:",
    ...skills.map((skill) => `- ${skill.name}: ${skill.description}`),
    "Use use_skill(name) only when a skill matches the task; read its instructions before acting.",
  ].join("\n");
}

export function createUseSkillTool(skills: Skill[]): Tool {
  const byName = new Map(skills.map((skill) => [skill.name, skill]));
  return defineTool({
    name: "use_skill",
    description:
      "Load the full instructions for an available skill. Use only when the skill's description matches the current task.",
    readOnly: true,
    parameters: z.object({
      name: z.string().min(1).max(64).describe("Skill name from the system prompt"),
    }),
    async execute(input) {
      const skill = byName.get(input.name);
      if (!skill) {
        const available = skills.map((item) => item.name).join(", ") || "(none)";
        throw new ToolError(`Unknown skill "${input.name}". Available: ${available}`);
      }
      return `# Skill: ${skill.name}\n\n${skill.instructions}`;
    },
    permissionKey(input) {
      return `use_skill:${input.name}`;
    },
  });
}
