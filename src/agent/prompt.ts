import { closeSync, openSync, readSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import type { PermissionMode } from "../permissions.js";
import { skillCatalog, type Skill } from "../skills.js";

const PROJECT_INSTRUCTION_FILES = ["AGENTS.md", "CLAUDE.md"];
const MAX_PROJECT_INSTRUCTIONS = 16 * 1024;

export interface ProjectInstructions {
  file: string;
  content: string;
}

/** Read the first root-level project instruction file, if present. */
export function loadProjectInstructions(workspace: string): ProjectInstructions | undefined {
  let root: string;
  try {
    root = realpathSync(workspace);
  } catch {
    return undefined;
  }
  for (const file of PROJECT_INSTRUCTION_FILES) {
    try {
      const real = realpathSync(join(root, file));
      const rel = relative(root, real);
      if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) continue;
      const size = statSync(real).size;
      const buffer = Buffer.alloc(MAX_PROJECT_INSTRUCTIONS);
      const fd = openSync(real, "r");
      let bytes = 0;
      try {
        bytes = readSync(fd, buffer, 0, buffer.length, 0);
      } finally {
        closeSync(fd);
      }
      const content = buffer.subarray(0, bytes).toString("utf8").trim();
      if (!content) continue;
      return {
        file,
        content:
          size > bytes
            ? `${content}\n[project instructions truncated]`
            : content,
      };
    } catch {
      // Try the next conventional file.
    }
  }
  return undefined;
}

export function buildSystemPrompt(options: {
  workspace: string;
  mode: PermissionMode;
  skills?: Skill[];
}): string {
  const instructions = loadProjectInstructions(options.workspace);
  return [
    "You are byt, a terminal coding agent. You work inside one workspace and use tools to inspect and change it.",
    "",
    `Workspace root: ${options.workspace}`,
    `Permission mode: ${options.mode}`,
    "",
    "Guidelines:",
    "- Inspect before you change: use read_file, glob, and grep instead of guessing.",
    "- Prefer edit_file for small changes and write_file for new files.",
    "- Use run_command for builds, tests, and git. Keep commands focused.",
    "- For office documents: read_file extracts text from .docx/.xlsx/.pptx/.pdf " +
      "(pass sheet to pick an XLSX worksheet). Use write_xlsx/write_docx/write_pptx " +
      "to create spreadsheets, documents and slides — they produce real Office files.",
    "- Do not claim to have run or changed something you did not.",
    "- When the task is done, reply with a short summary of what changed and how you verified it.",
    "- If a tool is denied or fails, adapt instead of repeating the same request.",
    ...(options.mode === "plan"
      ? ["- Plan mode is active: inspect and propose changes, but do not write files or run commands."]
      : options.mode === "read-only"
        ? ["- Read-only mode is active: inspect and explain, but do not modify anything."]
        : []),
    ...(instructions
      ? [
          "",
          `Project instructions (${instructions.file}):`,
          instructions.content,
        ]
      : []),
    "",
    ...(options.skills && options.skills.length > 0
      ? ["", skillCatalog(options.skills)]
      : []),
    "",
    `Current date: ${new Date().toISOString().slice(0, 10)}`,
  ].join("\n");
}
