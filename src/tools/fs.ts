import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, readlink, readdir, rename, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { extractOfficeText, extractPdfText, isOfficePath } from "../office/index.js";
import {
  getCachedRead,
  invalidateReadCache,
  readCacheKey,
  readFingerprint,
  setCachedRead,
} from "./read-cache.js";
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
    const info = await stat(abs);
    if (!info.isFile()) throw new ToolError(`Not a file: ${input.path}`);
    const rel = ctx.workspace.relative(abs);
    const office = isOfficePath(abs);
    const pdf = input.path.toLowerCase().endsWith(".pdf");
    const maxBytes = office || pdf ? MAX_OFFICE_BYTES : MAX_READ_BYTES;
    if (info.size > maxBytes) {
      throw new ToolError(`File is too large (${info.size} bytes); maximum is ${maxBytes}`);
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
      let text: string;
      try {
        text = extractOfficeText(abs, await readFile(abs), { sheet: input.sheet });
      } catch (error) {
        throw new ToolError(
          `Cannot extract text from ${input.path}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      return remember(text, "extracted text");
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
    await atomicWrite(abs, input.content);
    invalidateReadCache(abs);
    return `Wrote ${Buffer.byteLength(input.content)} bytes to ${ctx.workspace.relative(abs)}.`;
  },
});

const editSchema = z.object({
  path: z.string().min(1).describe("File path relative to the workspace root"),
  old_string: z.string().min(1).describe("Exact text to replace"),
  new_string: z.string().describe("Replacement text"),
  replace_all: z.boolean().optional().describe("Replace every occurrence (default false)"),
});

export const editFileTool = defineTool({
  name: "edit_file",
  description:
    "Replace an exact string in a text file. Fails if the string is missing or ambiguous; " +
    "set replace_all to replace every occurrence.",
  readOnly: false,
  parameters: editSchema,
  permissionKey: (input) => `edit_file:${input.path}`,
  async preview(input, workspace) {
    const abs = workspace.resolve(input.path);
    const current = await readTextOrEmpty(abs);
    const occurrences = countOccurrences(current, input.old_string);
    if (occurrences === 0) {
      return `edit_file ${input.path}\nold_string not found in the current file.`;
    }
    if (occurrences > 1 && !input.replace_all) {
      return `edit_file ${input.path}\nold_string occurs ${occurrences} times; set replace_all to true or provide a more specific string.`;
    }
    const updated = input.replace_all
      ? current.split(input.old_string).join(input.new_string)
      : current.replace(input.old_string, input.new_string);
    return `edit_file ${input.path} (${occurrences} match${occurrences === 1 ? "" : "es"})\n${previewDiff(current, updated, input.path)}`;
  },
  async execute(input, ctx) {
    const abs = ctx.workspace.resolve(input.path);
    const info = await stat(abs);
    if (!info.isFile()) throw new ToolError(`Not a file: ${input.path}`);
    if (info.size > MAX_READ_BYTES) throw new ToolError(`File is too large: ${input.path}`);

    const content = await readFile(abs, "utf8");
    const occurrences = countOccurrences(content, input.old_string);
    if (occurrences === 0) {
      throw new ToolError(
        `old_string not found in ${input.path}. Read the file and match the text exactly.`,
      );
    }
    if (occurrences > 1 && !input.replace_all) {
      throw new ToolError(
        `old_string occurs ${occurrences} times in ${input.path}; ` +
          "include more context or set replace_all=true.",
      );
    }
    const updated = input.replace_all
      ? content.split(input.old_string).join(input.new_string)
      : content.replace(input.old_string, input.new_string);
    await atomicWrite(abs, updated);
    invalidateReadCache(abs);
    return `Replaced ${occurrences} occurrence${occurrences === 1 ? "" : "s"} in ${ctx.workspace.relative(abs)}.`;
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
    const info = await stat(abs);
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
