import { lstat, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseSkillMarkdown, type Skill } from "./skills.js";

export const DRAFTS_DIR = ".drafts";

export interface SkillDraft {
  name: string;
  description: string;
  dir: string;
  sourceSessions: string[];
  confidence: string;
}

export interface DiscoveredDrafts {
  drafts: SkillDraft[];
  warnings: string[];
}

export function draftsRoot(workspace: string): string {
  return join(workspace, ".byt", "skills", DRAFTS_DIR);
}

export function activeSkillsRoot(workspace: string): string {
  return join(workspace, ".byt", "skills");
}

function field(raw: string, name: string): string | undefined {
  const match = new RegExp(`^${name}:\\s*(.+)$`, "m").exec(raw);
  return match?.[1]?.trim().replace(/^["']|["']$/g, "");
}

function parseSourceSessions(raw: string): string[] {
  const value = field(raw, "source_sessions");
  if (!value) return [];
  const inner = value.replace(/^\[|\]$/g, "");
  return inner
    .split(",")
    .map((item) => item.trim().replace(/^["']|["']$/g, ""))
    .filter(Boolean);
}

export async function listDrafts(workspace: string): Promise<DiscoveredDrafts> {
  const root = draftsRoot(workspace);
  const warnings: string[] = [];
  const drafts: SkillDraft[] = [];
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { drafts, warnings };
    throw error;
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const dir = join(root, entry.name);
    try {
      const raw = await readFile(join(dir, "SKILL.md"), "utf8");
      const skill = parseSkillMarkdown(raw, dir, "workspace");
      drafts.push({
        name: skill.name,
        description: skill.description,
        dir,
        sourceSessions: parseSourceSessions(raw),
        confidence: field(raw, "confidence") ?? "unknown",
      });
    } catch (error) {
      warnings.push(`${dir}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  drafts.sort((a, b) => a.name.localeCompare(b.name));
  return { drafts, warnings };
}

function assertName(name: string): void {
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(name)) throw new Error(`invalid skill name: ${name}`);
}

/** Approve a draft by moving it into the active skills tree. Never overwrites. */
export async function approveDraft(workspace: string, name: string): Promise<Skill> {
  assertName(name);
  const draftDir = join(draftsRoot(workspace), name);
  const targetDir = join(activeSkillsRoot(workspace), name);
  let draftInfo;
  try {
    draftInfo = await lstat(draftDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new Error(`draft not found: ${name}`);
    throw error;
  }
  if (!draftInfo.isDirectory()) throw new Error(`draft is not a directory: ${name}`);
  try {
    await lstat(targetDir);
    throw new Error(`active skill already exists: ${name}`);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const file = join(draftDir, "SKILL.md");
  const raw = await readFile(file, "utf8");
  if (!/^status:\s*draft\s*$/m.test(raw)) {
    throw new Error(`draft ${name} is missing "status: draft"`);
  }
  const skill = parseSkillMarkdown(raw, draftDir, "workspace");
  await writeFile(file, raw.replace(/^status:\s*draft\s*$/m, "status: active"), "utf8");
  await mkdir(activeSkillsRoot(workspace), { recursive: true });
  await rename(draftDir, targetDir);
  return { ...skill, dir: targetDir };
}

export async function rejectDraft(workspace: string, name: string): Promise<void> {
  assertName(name);
  const draftDir = join(draftsRoot(workspace), name);
  let info;
  try {
    info = await lstat(draftDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new Error(`draft not found: ${name}`);
    throw error;
  }
  if (!info.isDirectory()) throw new Error(`draft is not a directory: ${name}`);
  await rm(draftDir, { recursive: true, force: false });
}

export async function writeGeneratedDraft(
  workspace: string,
  raw: string,
  name: string,
): Promise<{ path: string; skill: Skill }> {
  assertName(name);
  const dir = join(draftsRoot(workspace), name);
  try {
    await lstat(dir);
    throw new Error(`draft already exists: ${name}`);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const skill = parseSkillMarkdown(raw, dir, "workspace");
  await mkdir(dir, { recursive: true });
  const path = join(dir, "SKILL.md");
  await writeFile(path, raw, "utf8");
  return { path, skill };
}

export async function readDraft(workspace: string, name: string): Promise<{ draft: SkillDraft; raw: string }> {
  assertName(name);
  const dir = join(draftsRoot(workspace), name);
  const raw = await readFile(join(dir, "SKILL.md"), "utf8");
  const skill = parseSkillMarkdown(raw, dir, "workspace");
  return {
    draft: {
      name: skill.name,
      description: skill.description,
      dir,
      sourceSessions: parseSourceSessions(raw),
      confidence: field(raw, "confidence") ?? "unknown",
    },
    raw,
  };
}
