import { readFile, stat } from "node:fs/promises";
import { Workspace } from "./workspace.js";

export interface ExpandMentionsOptions {
  /** Workspace root used to resolve and jail paths. */
  workspace: string;
  /** Maximum number of files to inline (default 10). */
  maxFiles?: number;
  /** Maximum bytes read from one file (default 50_000). */
  maxFileBytes?: number;
  /** Maximum bytes inlined in total (default 100_000). */
  maxTotalBytes?: number;
}

export interface ExpandMentionsResult {
  /** The prompt with referenced file contents appended. */
  text: string;
  /** Paths that were inlined, relative to the workspace. */
  files: string[];
  /** Human-readable notes about mentions that were skipped. */
  warnings: string[];
}

// `@path` only when it starts a word, so emails and URLs are left alone.
const MENTION = /(^|[\s(])@([A-Za-z0-9._/-]+)/g;

/**
 * Inline `@path` references as context blocks. Unknown paths are left in the
 * prompt untouched; paths outside the workspace are refused.
 */
export async function expandMentions(
  prompt: string,
  options: ExpandMentionsOptions,
): Promise<ExpandMentionsResult> {
  const maxFiles = options.maxFiles ?? 10;
  const maxFileBytes = options.maxFileBytes ?? 50_000;
  const maxTotalBytes = options.maxTotalBytes ?? 100_000;
  const seen = new Set<string>();
  const files: string[] = [];
  const warnings: string[] = [];
  const blocks: string[] = [];
  let total = 0;
  const workspace = new Workspace(options.workspace);

  for (const match of prompt.matchAll(MENTION)) {
    const raw = match[2]!;
    if (seen.has(raw)) continue;
    seen.add(raw);
    let absolute: string;
    try {
      absolute = workspace.resolve(raw);
    } catch (error) {
      warnings.push(`@${raw}: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    const info = await stat(absolute).catch(() => null);
    if (info === null) continue; // Not a path: leave the text as written.
    if (info.isDirectory()) {
      warnings.push(`@${raw}: is a directory (mention a file)`);
      continue;
    }
    if (!info.isFile()) {
      warnings.push(`@${raw}: not a regular file`);
      continue;
    }
    if (files.length >= maxFiles) {
      warnings.push(`@${raw}: skipped (limit ${maxFiles} files)`);
      continue;
    }
    if (info.size > maxFileBytes) {
      warnings.push(`@${raw}: skipped (${info.size} bytes > ${maxFileBytes})`);
      continue;
    }
    if (total + info.size > maxTotalBytes) {
      warnings.push(`@${raw}: skipped (total reference budget ${maxTotalBytes} bytes)`);
      continue;
    }
    const buffer = await readFile(absolute);
    if (buffer.includes(0)) {
      warnings.push(`@${raw}: skipped (binary file)`);
      continue;
    }
    const content = buffer.toString("utf8");
    total += buffer.length;
    files.push(raw);
    blocks.push(
      `<referenced_file path="${raw}">\n${content}${content.endsWith("\n") ? "" : "\n"}</referenced_file>`,
    );
  }

  if (blocks.length === 0) return { text: prompt, files, warnings };
  return {
    text: `${prompt}\n\n<referenced_files>\n${blocks.join("\n")}\n</referenced_files>`,
    files,
    warnings,
  };
}
