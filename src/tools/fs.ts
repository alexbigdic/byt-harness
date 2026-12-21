import { randomUUID } from "node:crypto";
import { createReadStream, openSync, closeSync, readSync } from "node:fs";
import { createInterface } from "node:readline";
import { lstat, mkdir, readFile, readlink, readdir, rename, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { extractOfficeText, extractPdfText, isOfficePath, listXlsxSheets } from "../office/index.js";
import {
  getCachedRead,
  invalidateReadCache,
  readCacheKey,
  readFingerprint,
  setCachedRead,
} from "./read-cache.js";
import { parseJsonArray } from "./coerce.js";
import { defineTool, ToolError } from "./types.js";

const MAX_READ_BYTES = 2 * 1024 * 1024;
const MAX_OFFICE_BYTES = 20 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 100 * 1024;

const readSchema = z.object({
  path: z.string().min(1).describe("File path relative to the workspace root"),
  offset: z.number().int().min(1).optional().describe("1-based first line (default 1)"),
  limit: z
    .number()
    .int()
    .min(1)
    .max(2000)
    .optional()
    .describe("Maximum number of lines to return (default 500)"),
  sheet: z
    .union([z.string().min(1), z.number().int().positive()])
    .optional()
    .describe("For .xlsx, worksheet name or 1-based index (default: first sheet)"),
});

export const readFileTool = defineTool({
  name: "read_file",
  description:
    "Read a UTF-8 text file, or extract text from .docx/.xlsx/.pptx office documents " +
    "or .pdf files (PDF requires pdftotext from Poppler). For .xlsx, pass sheet to select " +
    "a worksheet by name or 1-based index (default: first). Returns a header with the " +
    "line range and the selected lines.",
  readOnly: true,
  parameters: readSchema,
  async execute(input, ctx) {
    const abs = ctx.workspace.resolve(input.path);
    const info = await stat(abs).catch(() => null);
    if (info === null) throw new ToolError(`File not found: ${input.path}`);
    if (info.isDirectory()) {
      throw new ToolError(`Not a file: ${input.path} (use list_dir for directories)`);
    }
    if (!info.isFile()) throw new ToolError(`Not a regular file: ${input.path}`);
    const rel = ctx.workspace.relative(abs);
    const office = isOfficePath(abs);
    const pdf = input.path.toLowerCase().endsWith(".pdf");
    const maxBytes = office || pdf ? MAX_OFFICE_BYTES : MAX_READ_BYTES;
    if (info.size > maxBytes) {
      if (office || pdf) {
        throw new ToolError(`File is too large (${info.size} bytes); maximum is ${maxBytes}`);
      }
      const offset = input.offset ?? 1;
      const limit = input.limit ?? 500;
      const window = await readLargeTextWindow(abs, offset, limit);
      return formatLargeWindow(rel, window, info.size, offset, limit);
    }

    const offset = input.offset ?? 1;
    const limit = input.limit ?? 500;
    const kind = office ? "office" : pdf ? "pdf" : "text";
    const sheetVariant = input.sheet === undefined ? undefined : String(input.sheet);
    const cacheKey = readCacheKey(abs, kind, offset, limit, sheetVariant);
    const fingerprint = readFingerprint(info);
    const cached = getCachedRead(cacheKey, fingerprint);
    if (cached !== undefined) return cached;

    const remember = (text: string, suffix?: string): string => {
      const result = formatLines(rel, text, offset, limit, suffix);
      setCachedRead(cacheKey, fingerprint, result);
      return result;
    };

    if (office) {
      const bytes = await readFile(abs);
      let suffix = "extracted text";
      if (abs.toLowerCase().endsWith(".xlsx")) {
        try {
          const sheets = listXlsxSheets(bytes);
          if (sheets.length > 1) {
            const selected =
              typeof input.sheet === "number"
                ? sheets[input.sheet - 1] ?? String(input.sheet)
                : input.sheet ?? sheets[0] ?? "";
            suffix = `sheet "${selected}" of ${sheets.length}: ${sheets.join(", ")}`;
          } else if (sheets.length === 1) {
            suffix = `sheet "${sheets[0]}"`;
          }
        } catch {
          // Sheet discovery is best-effort; extraction below still reports real errors.
        }
      }
      let text: string;
      try {
        text = extractOfficeText(abs, bytes, { sheet: input.sheet });
      } catch (error) {
        throw new ToolError(
          `Cannot extract text from ${input.path}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      return remember(text, suffix);
    }

    if (pdf) {
      try {
        return remember(await extractPdfText(abs), "extracted text");
      } catch (error) {
        throw new ToolError(
          `Cannot extract text from ${input.path}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    const content = await readFile(abs, "utf8");
    if (content.includes("\0")) throw new ToolError(`File appears to be binary: ${input.path}`);
    return remember(content);
  },
});

const writeSchema = z.object({
  path: z.string().min(1).describe("File path relative to the workspace root"),
  content: z.string().describe("Full file content to write"),
});

export const writeFileTool = defineTool({
  name: "write_file",
  description:
    "Create or overwrite a text file in the workspace. Parent directories are created. " +
    "The write is atomic.",
  readOnly: false,
  parameters: writeSchema,
  permissionKey: (input) => `write_file:${input.path}`,
  async preview(input, workspace) {
    const abs = workspace.resolve(input.path);
    const current = await readTextOrEmpty(abs);
    return `write_file ${input.path}\n${previewDiff(current, input.content, input.path)}`;
  },
  async execute(input, ctx) {
    const abs = ctx.workspace.resolve(input.path);
    const info = await stat(abs).catch(() => null);
    if (info?.isDirectory()) throw new ToolError(`Path is a directory: ${input.path}`);
    await mkdir(dirname(abs), { recursive: true });
    await ctx.checkpoint?.capture(abs);
    await atomicWrite(abs, input.content);
    invalidateReadCache(abs);
    return `Wrote ${Buffer.byteLength(input.content)} bytes to ${ctx.workspace.relative(abs)}.`;
  },
});

const singleEditSchema = z.object({
  old_string: z.string().min(1).describe("Exact text to replace"),
  new_string: z.string().describe("Replacement text"),
  replace_all: z.boolean().optional().describe("Replace every occurrence (default false)"),
});

const editSchema = z
  .object({
    path: z.string().min(1).describe("File path relative to the workspace root"),
    old_string: z.string().min(1).optional().describe("Exact text to replace (single-edit form)"),
    new_string: z.string().optional().describe("Replacement text (single-edit form)"),
    replace_all: z.boolean().optional().describe("Replace every occurrence (single-edit form)"),
    edits: z
      .preprocess(parseJsonArray, z.array(singleEditSchema).min(1))
      .optional()
      .describe("Apply several replacements atomically in the given order (batch form)"),
  })
  .refine((input) => input.edits !== undefined || (input.old_string !== undefined && input.new_string !== undefined), {
    message: "provide either edits[] or old_string + new_string",
  });

export const editFileTool = defineTool({
  name: "edit_file",
  description:
    "Replace exact text in a text file. Single edit: old_string + new_string (+ optional " +
    "replace_all). Batch: edits:[{old_string,new_string,replace_all?}] applies several " +
    "replacements atomically in order. Every old_string must be unambiguous (or set " +
    "replace_all); a failed match aborts the whole batch with no write.",
  readOnly: false,
  parameters: editSchema,
  permissionKey: (input) => `edit_file:${input.path}`,
  async preview(input, workspace) {
    const abs = workspace.resolve(input.path);
    const current = await readTextOrEmpty(abs);
    try {
      const { updated, count } = applyEdits(current, input);
      const detail = input.edits ? `${input.edits.length} edit(s)` : `${count} match${count === 1 ? "" : "es"}`;
      return `edit_file ${input.path} (${detail})\n${previewDiff(current, updated, input.path)}`;
    } catch (error) {
      return `edit_file ${input.path}\n${error instanceof Error ? error.message : String(error)}`;
    }
  },
  async execute(input, ctx) {
    const abs = ctx.workspace.resolve(input.path);
    const info = await stat(abs).catch(() => null);
    if (info === null) throw new ToolError(`File not found: ${input.path}`);
    if (!info.isFile()) throw new ToolError(`Not a file: ${input.path}`);
    if (info.size > MAX_READ_BYTES) throw new ToolError(`File is too large: ${input.path}`);

    const content = await readFile(abs, "utf8");
    let updated: string;
    let count: number;
    try {
      ({ updated, count } = applyEdits(content, input));
    } catch (error) {
      throw new ToolError(error instanceof Error ? error.message : String(error));
    }
    await ctx.checkpoint?.capture(abs);
    await atomicWrite(abs, updated);
    invalidateReadCache(abs);
    return `Replaced ${count} occurrence${count === 1 ? "" : "s"} in ${ctx.workspace.relative(abs)}.`;
  },
});

const listSchema = z.object({
  path: z.string().optional().describe("Directory path relative to the workspace root (default .)"),
});

export const listDirTool = defineTool({
  name: "list_dir",
  description: "List the immediate children of a workspace directory.",
  readOnly: true,
  parameters: listSchema,
  async execute(input, ctx) {
    const rawPath = input.path ?? ".";
    const abs = ctx.workspace.resolve(rawPath);
    const info = await stat(abs).catch(() => null);
    if (info === null) throw new ToolError(`Directory not found: ${rawPath}`);
    if (!info.isDirectory()) throw new ToolError(`Not a directory: ${rawPath}`);
    const entries = await readdir(abs, { withFileTypes: true });
    entries.sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    const lines: string[] = [];
    for (const entry of entries.slice(0, 500)) {
      const full = ctx.workspace.resolve(join(rawPath, entry.name));
      if (entry.isDirectory()) {
        lines.push(`d ${entry.name}/`);
      } else if (entry.isSymbolicLink()) {
        const target = await readlink(full).catch(() => "?");
        lines.push(`l ${entry.name} -> ${target}`);
      } else {
        const size = (await lstat(full)).size;
        lines.push(`f ${entry.name} (${size} bytes)`);
      }
    }
    if (entries.length > 500) lines.push(`[truncated: ${entries.length - 500} more entries]`);
    const header = `# ${ctx.workspace.relative(abs)} (${entries.length} entries)`;
    return capOutput(`${header}\n${lines.join("\n")}`);
  },
});

interface LargeWindow {
  lines: string[];
  reachedEnd: boolean;
  binary: boolean;
}

/**
 * Stream a window of lines from a file larger than the in-memory read limit so
 * big logs stay readable without loading the whole file.
 */
async function readLargeTextWindow(abs: string, offset: number, limit: number): Promise<LargeWindow> {
  const probe = Buffer.alloc(8192);
  const fd = openSync(abs, "r");
  let probed = 0;
  try {
    probed = readSync(fd, probe, 0, probe.length, 0);
  } finally {
    closeSync(fd);
  }
  if (probe.subarray(0, probed).includes(0)) return { lines: [], reachedEnd: false, binary: true };

  const stream = createReadStream(abs, { encoding: "utf8" });
  const reader = createInterface({ input: stream, crlfDelay: Infinity });
  const lines: string[] = [];
  let index = 0;
  let reachedEnd = true;
  try {
    for await (const line of reader) {
      index += 1;
      if (index < offset) continue;
      lines.push(line);
      if (lines.length >= limit) {
        reachedEnd = false;
        break;
      }
    }
  } finally {
    reader.close();
    stream.destroy();
  }
  return { lines, reachedEnd, binary: false };
}

function formatLargeWindow(
  rel: string,
  window: LargeWindow,
  size: number,
  offset: number,
  limit: number,
): string {
  if (window.binary) throw new ToolError(`File appears to be binary: ${rel}`);
  if (window.lines.length === 0) {
    return `# ${rel} (no lines at offset ${offset}; file is ${size} bytes)`;
  }
  const start = offset;
  const end = offset + window.lines.length - 1;
  const header =
    `# ${rel} (large file ${size} bytes: lines ${start}-${end}` +
    `${window.reachedEnd ? " to end" : `, limit ${limit}`})`;
  const footer = window.reachedEnd ? "" : `\n[more lines follow: read with offset ${end + 1}]`;
  return capOutput(`${header}\n${window.lines.join("\n")}${footer}`);
}

function formatLines(
  rel: string,
  content: string,
  offset = 1,
  limit = 500,
  label?: string,
): string {
  const lines = content.split("\n");
  if (lines.at(-1) === "") lines.pop();
  const total = lines.length;
  if (total === 0) return `# ${rel}${label ? ` (${label})` : ""} (empty)`;
  const start = Math.min(offset, total);
  const end = Math.min(start + limit - 1, total);
  const selected = lines.slice(start - 1, end).join("\n");
  const qualifier = label ? `${label}, ` : "";
  const header = `# ${rel} (${qualifier}lines ${start}-${end} of ${total})`;
  const footer = end < total ? `\n[truncated: ${total - end} more lines]` : "";
  return capOutput(`${header}\n${selected}${footer}`);
}

export async function atomicWrite(abs: string, content: string | Buffer): Promise<void> {
  const temp = `${abs}.tmp-${process.pid}-${randomUUID()}`;
  await writeFile(temp, content);
  await rename(temp, abs);
}

interface EditOperation {
  old_string: string;
  new_string?: string;
  replace_all?: boolean;
}

interface EditInput {
  old_string?: string;
  new_string?: string;
  replace_all?: boolean;
  edits?: EditOperation[];
}

/** Apply one or more exact replacements atomically; throws before any write on failure. */
function applyEdits(
  content: string,
  input: EditInput,
): { updated: string; count: number } {
  const operations: EditOperation[] = input.edits ?? [
    { old_string: input.old_string!, new_string: input.new_string, replace_all: input.replace_all },
  ];
  let updated = content;
  let total = 0;
  for (const [index, op] of operations.entries()) {
    let needle = op.old_string;
    let replacement = op.new_string ?? "";
    let occurrences = countOccurrences(updated, needle);
    if (occurrences === 0 && updated.includes("\r\n") && !needle.includes("\r\n")) {
      // CRLF files: retry with the file's line endings so a LF-based edit still matches.
      const crlfNeedle = needle.replace(/\r?\n/g, "\r\n");
      if (countOccurrences(updated, crlfNeedle) > 0) {
        needle = crlfNeedle;
        replacement = replacement.replace(/\r?\n/g, "\r\n");
        occurrences = countOccurrences(updated, needle);
      }
    }
    const label = input.edits ? `edits[${index}] (${truncateLabel(op.old_string)})` : "old_string";
    if (occurrences === 0) {
      const hint = nearestSnippet(updated, op.old_string);
      throw new ToolError(
        `${label} not found. Read the file and match the text exactly.` + (hint ? `\n${hint}` : ""),
      );
    }
    if (occurrences > 1 && op.replace_all !== true) {
      throw new ToolError(
        `${label} occurs ${occurrences} times; include more context or set replace_all=true.`,
      );
    }
    updated = op.replace_all === true
      ? updated.split(needle).join(replacement)
      : updated.replace(needle, replacement);
    total += occurrences;
  }
  return { updated, count: total };
}

const MAX_SUGGESTION_CHARS = 600;

/**
 * Find the closest window of lines to `needle` so a failed edit can show the
 * model what the file actually contains (usually a whitespace or typo drift).
 */
export function nearestSnippet(content: string, needle: string): string | undefined {
  const needleLines = needle.split("\n").map((line) => line.trim());
  while (needleLines.length > 0 && needleLines.at(-1) === "") needleLines.pop();
  while (needleLines.length > 0 && needleLines[0] === "") needleLines.shift();
  if (needleLines.length === 0) return undefined;

  const contentLines = content.split("\n");
  const size = needleLines.length;
  if (contentLines.length < size) return undefined;

  let bestStart = -1;
  let bestScore = 0;
  for (let start = 0; start + size <= contentLines.length; start += 1) {
    let score = 0;
    for (let index = 0; index < size; index += 1) {
      const actual = contentLines[start + index]!.trim();
      const expected = needleLines[index]!;
      if (actual === expected) score += 2;
      else if (expected !== "" && (actual.includes(expected) || expected.includes(actual))) score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      bestStart = start;
    }
  }

  // Require at least half the lines to be exact or near matches.
  if (bestStart < 0 || bestScore < Math.max(2, Math.ceil(size))) return undefined;
  const snippet = contentLines.slice(bestStart, bestStart + size).join("\n");
  const clipped =
    snippet.length > MAX_SUGGESTION_CHARS ? `${snippet.slice(0, MAX_SUGGESTION_CHARS)}…` : snippet;
  return (
    `Closest match at lines ${bestStart + 1}-${bestStart + size}:\n` +
    clipped
      .split("\n")
      .map((line) => `  ${line}`)
      .join("\n")
  );
}

function truncateLabel(text: string): string {
  const shown = text.replace(/\s+/g, " ").slice(0, 40);
  return shown.length < text.length ? `${shown}…` : shown;
}

function countOccurrences(haystack: string, needle: string): number {
  let count = 0;
  let index = 0;
  while ((index = haystack.indexOf(needle, index)) !== -1) {
    count += 1;
    index += needle.length;
  }
  return count;
}

function capOutput(text: string): string {
  if (Buffer.byteLength(text) <= MAX_OUTPUT_BYTES) return text;
  return `${text.slice(0, MAX_OUTPUT_BYTES)}\n[output truncated at ${MAX_OUTPUT_BYTES} bytes]`;
}

async function readTextOrEmpty(path: string): Promise<string> {
  try {
    const info = await stat(path);
    if (!info.isFile() || info.size > MAX_READ_BYTES) return "";
    return await readFile(path, "utf8");
  } catch {
    return "";
  }
}

function previewDiff(oldText: string, newText: string, path: string): string {
  const oldLines = oldText.split("\n");
  const newLines = newText.split("\n");
  if (oldText === "") {
    const added = newLines.slice(0, 40).map((line) => `+${line}`);
    return [`--- ${path} (new file)`, "+++ " + path, ...added, ...(newLines.length > 40 ? ["[diff truncated]"] : [])].join("\n");
  }

  let start = 0;
  while (start < oldLines.length && start < newLines.length && oldLines[start] === newLines[start]) {
    start += 1;
  }
  let oldEnd = oldLines.length;
  let newEnd = newLines.length;
  while (oldEnd > start && newEnd > start && oldLines[oldEnd - 1] === newLines[newEnd - 1]) {
    oldEnd -= 1;
    newEnd -= 1;
  }
  if (oldEnd === start && newEnd === start) return "no changes";

  const lines = [`--- ${path} (current)`, `+++ ${path} (proposed)`];
  const before = oldLines.slice(Math.max(0, start - 3), start);
  for (const line of before) lines.push(` ${line}`);
  for (const line of oldLines.slice(start, oldEnd)) lines.push(`-${line}`);
  for (const line of newLines.slice(start, newEnd)) lines.push(`+${line}`);
  const after = oldLines.slice(oldEnd, oldEnd + 3);
  for (const line of after) lines.push(` ${line}`);
  if (lines.length > 60) {
    lines.length = 60;
    lines.push("[diff truncated]");
  }
  return lines.join("\n");
}
