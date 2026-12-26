import { readdir } from "node:fs/promises";
import { join, relative, sep } from "node:path";

const IGNORED = new Set([
  ".git", "node_modules", "dist", "build", "coverage", ".next", ".nuxt", ".cache",
  ".byt", "__pycache__", ".venv", "venv", ".pnpm-store", "target", "vendor",
]);

/** Bounded recursive file listing used by the TUI `@` completer. */
export async function listWorkspaceFiles(
  root: string,
  options: { limit?: number; maxDepth?: number } = {},
): Promise<string[]> {
  const limit = options.limit ?? 5000;
  const maxDepth = options.maxDepth ?? 12;
  const files: string[] = [];
  const visit = async (dir: string, depth: number): Promise<void> => {
    if (files.length >= limit || depth > maxDepth) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (files.length >= limit) return;
      if (entry.name.startsWith(".") && entry.name !== ".github") continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (IGNORED.has(entry.name)) continue;
        await visit(full, depth + 1);
      } else if (entry.isFile()) {
        files.push(relative(root, full).split(sep).join("/"));
      }
    }
  };
  await visit(root, 0);
  return files.sort();
}

export interface Mention {
  /** Index of the `@` in the input. */
  start: number;
  /** Text typed after `@` up to the cursor. */
  query: string;
}

/**
 * Find an active `@mention` token ending at the cursor. Only tokens that start
 * a word qualify, so emails like user@example.com are ignored.
 */
export function mentionAt(input: string, cursor: number): Mention | undefined {
  const position = Math.max(0, Math.min(cursor, input.length));
  let start = position;
  while (start > 0 && !/\s/.test(input[start - 1]!)) start -= 1;
  if (input[start] !== "@") return undefined;
  const query = input.slice(start + 1, position);
  if (/[\s]/.test(query)) return undefined;
  return { start, query };
}

/**
 * Fuzzy-rank workspace paths for a mention query. Exact prefix matches come
 * first, then basename prefixes, then subsequence matches; ties keep path order.
 */
export function rankFiles(files: string[], query: string, limit = 5): string[] {
  const needle = query.toLowerCase();
  if (needle === "") return [...files].sort().slice(0, limit);
  const scored: Array<{ file: string; score: number }> = [];
  for (const file of files) {
    const lower = file.toLowerCase();
    const base = lower.slice(lower.lastIndexOf("/") + 1);
    let score = 0;
    if (lower.startsWith(needle)) score = 3;
    else if (base.startsWith(needle)) score = 2;
    else if (isSubsequence(needle, lower)) score = 1;
    if (score === 0) continue;
    // Prefer shorter paths within the same tier.
    scored.push({ file, score: score * 1000 - lower.length });
  }
  scored.sort((a, b) => b.score - a.score || a.file.localeCompare(b.file));
  return scored.slice(0, limit).map((item) => item.file);
}

function isSubsequence(needle: string, haystack: string): boolean {
  let index = 0;
  for (const char of haystack) {
    if (char === needle[index]) index += 1;
    if (index === needle.length) return true;
  }
  return false;
}

/** Replace the active mention with `@path`. */
export function completeMention(
  input: string,
  cursor: number,
  path: string,
): { input: string; cursor: number } {
  const mention = mentionAt(input, cursor);
  if (!mention) return { input, cursor };
  const inserted = `@${path}`;
  return {
    input: input.slice(0, mention.start) + inserted + input.slice(cursor),
    cursor: mention.start + inserted.length,
  };
}

/**
 * Insert `@path` at the cursor for the interactive file picker. When the cursor
 * is already inside an `@mention`, complete that mention in place; otherwise
 * add spacing so the inserted token stays a separate word.
 */
export function insertFileMention(
  input: string,
  cursor: number,
  path: string,
): { input: string; cursor: number } {
  const position = Math.max(0, Math.min(cursor, input.length));
  if (mentionAt(input, position)) return completeMention(input, position, path);
  const before = input.slice(0, position);
  const after = input.slice(position);
  const prefix = before !== "" && !/\s$/.test(before) ? " " : "";
  const suffix = after === "" || /^\s/.test(after) ? "" : " ";
  const inserted = `${prefix}@${path}${suffix}`;
  return {
    input: before + inserted + after,
    cursor: position + inserted.length,
  };
}
