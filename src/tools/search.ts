import { closeSync, createReadStream, openSync, readSync } from "node:fs";
import { glob, readFile, readdir, stat } from "node:fs/promises";
import { createInterface } from "node:readline";
import { basename, join, sep } from "node:path";
import { z } from "zod";
import { extractOfficeText, extractPdfText, isOfficePath, listXlsxSheets } from "../office/index.js";
import { defineTool, ToolError } from "./types.js";

const MAX_FILE_BYTES = 1024 * 1024;
const MAX_OUTPUT_BYTES = 100 * 1024;
const IGNORED_DIRS = new Set([
  "node_modules",
  ".git",
  ".hg",
  ".svn",
  "dist",
  "build",
  "coverage",
  ".next",
  ".nuxt",
  ".cache",
  ".venv",
  "target",
]);

const globSchema = z.object({
  pattern: z.string().min(1).describe('Glob pattern, e.g. "src/**/*.ts"'),
  path: z.string().optional().describe("Base directory relative to the workspace root (default .)"),
  limit: z.number().int().min(1).max(1000).optional().describe("Maximum matches (default 200)"),
});

export const globTool = defineTool({
  name: "glob",
  description:
    'Find files by glob pattern. Supports "*", "**", and "?". Results are relative to the workspace root.',
  readOnly: true,
  parameters: globSchema,
  async execute(input, ctx) {
    if (input.pattern.startsWith("/") || input.path?.startsWith("/")) {
      throw new ToolError("Glob patterns and paths must be relative to the workspace root");
    }
    const base = input.path ?? ".";
    const baseAbs = ctx.workspace.resolve(base);
    const info = await stat(baseAbs).catch(() => null);
    if (info === null) throw new ToolError(`Directory not found: ${base}`);
    if (!info.isDirectory()) throw new ToolError(`Not a directory: ${base}`);

    const limit = input.limit ?? 200;
    const results: string[] = [];
    for await (const match of glob(input.pattern, { cwd: baseAbs })) {
      throwIfAborted(ctx.signal);
      const normalized = match.split(sep).join("/");
      if (isIgnored(normalized)) continue;
      const abs = ctx.workspace.resolve(join(base, normalized));
      results.push(ctx.workspace.relative(abs).split(sep).join("/"));
      if (results.length >= limit + 1) break;
    }
    results.sort();
    const shown = results.slice(0, limit);
    const suffix = results.length > limit ? `\n[truncated at ${limit} matches]` : "";
    return capOutput(
      `# ${shown.length} match${shown.length === 1 ? "" : "es"}\n${shown.join("\n")}${suffix}`,
    );
  },
});

const grepSchema = z.object({
  pattern: z.string().min(1).describe("JavaScript regular expression to search for"),
  path: z.string().optional().describe("File or directory relative to the workspace root (default .)"),
  glob: z.string().optional().describe('Only search files matching this glob, e.g. "*.ts"'),
  ignore_case: z.boolean().optional().describe("Case-insensitive search"),
  max_results: z.number().int().min(1).max(500).optional().describe("Maximum matches (default 100)"),
  include_office: z
    .boolean()
    .optional()
    .describe("Also search inside .docx/.xlsx/.pptx/.pdf by extracting their text (slower)"),
});

export const grepTool = defineTool({
  name: "grep",
  description:
    "Search file contents with a regular expression. Skips binaries, node_modules, .git, and build output. " +
    "Set include_office to search inside Office documents and PDFs by extracting their text.",
  readOnly: true,
  parameters: grepSchema,
  async execute(input, ctx) {
    let regex: RegExp;
    try {
      regex = new RegExp(input.pattern, input.ignore_case ? "i" : "");
    } catch (error) {
      throw new ToolError(`Invalid regular expression: ${error instanceof Error ? error.message : error}`);
    }
    const nameFilter = input.glob ? globToRegExp(input.glob) : undefined;
    const abs = ctx.workspace.resolve(input.path ?? ".");
    const info = await stat(abs).catch(() => null);
    if (info === null) throw new ToolError(`Path not found: ${input.path ?? "."}`);
    const limit = input.max_results ?? 100;
    const matches: string[] = [];
    let scanned = 0;
    let matchedFiles = 0;
    const skipped: string[] = [];

    const searchLargeTextFile = async (file: string, rel: string): Promise<void> => {
      const probe = Buffer.alloc(8192);
      const fd = openSync(file, "r");
      let probed = 0;
      try {
        probed = readSync(fd, probe, 0, probe.length, 0);
      } finally {
        closeSync(fd);
      }
      if (probe.subarray(0, probed).includes(0)) return;

      const stream = createReadStream(file, { encoding: "utf8" });
      const reader = createInterface({ input: stream, crlfDelay: Infinity });
      let index = 0;
      let fileMatched = false;
      try {
        for await (const line of reader) {
          throwIfAborted(ctx.signal);
          index += 1;
          if (!regex.test(line)) continue;
          fileMatched = true;
          matches.push(`${rel}:${index}: ${clipMatchLine(line, regex)}`);
          if (matches.length >= limit) return;
        }
      } finally {
        reader.close();
        stream.destroy();
      }
      scanned += 1;
      if (fileMatched) matchedFiles += 1;
    };

    const searchFile = async (file: string): Promise<void> => {
      throwIfAborted(ctx.signal);
      const rel = ctx.workspace.relative(file).split(sep).join("/");
      if (nameFilter && !nameFilter.test(rel) && !nameFilter.test(basename(rel))) return;
      const fileInfo = await stat(file);
      if (!fileInfo.isFile()) return;
      const office = isOfficePath(file);
      const pdf = file.toLowerCase().endsWith(".pdf");
      const searchableOffice = input.include_office === true && (office || pdf);
      if (fileInfo.size > MAX_FILE_BYTES && !searchableOffice) {
        if (office) {
          // Office/PDF files need the whole buffer; report rather than silently skip.
          skipped.push(`${rel} (${Math.round(fileInfo.size / 1024 / 1024)} MiB > ${Math.round(MAX_FILE_BYTES / 1024 / 1024)} MiB)`);
          return;
        }
        await searchLargeTextFile(file, rel);
        return;
      }
      let content: string | null = null;
      if (searchableOffice) {
        try {
          const bytes = await readFile(file);
          if (file.toLowerCase().endsWith(".xlsx")) {
            // Include every worksheet so matches on non-first sheets are not missed.
            const names = listXlsxSheets(bytes);
            content = names
              .map((name, index) =>
                `[sheet ${index + 1}: ${name}]\n${extractOfficeText(file, bytes, { sheet: name })}`,
              )
              .join("\n");
          } else {
            content = pdf ? await extractPdfText(file) : extractOfficeText(file, bytes);
          }
        } catch {
          content = null;
        }
      } else {
        content = await readFile(file, "utf8").catch(() => null);
        if (content !== null && content.includes("\0")) content = null;
      }
      if (content === null) return;
      scanned += 1;
      const lines = content.split("\n");
      let fileMatched = false;
      for (let index = 0; index < lines.length; index += 1) {
        if (!regex.test(lines[index]!)) continue;
        fileMatched = true;
        matches.push(`${rel}:${index + 1}: ${clipMatchLine(lines[index]!, regex)}`);
        if (matches.length >= limit) return;
      }
      if (fileMatched) matchedFiles += 1;
    };

    if (info.isFile()) {
      await searchFile(abs);
    } else if (info.isDirectory()) {
      for await (const file of walk(abs, ctx.signal)) {
        await searchFile(file);
        if (matches.length >= limit) break;
      }
    } else {
      throw new ToolError(`Not a file or directory: ${input.path ?? "."}`);
    }

    const skipNote =
      skipped.length > 0
        ? `\n[skipped ${skipped.length} file(s) over ${Math.round(MAX_FILE_BYTES / 1024 / 1024)} MiB: ${skipped.slice(0, 5).join(", ")}${skipped.length > 5 ? ", …" : ""}]`
        : "";
    if (matches.length === 0) {
      return `No matches for /${input.pattern}/.${skipNote ? `\n${skipNote.trim()}` : ""}`;
    }
    const suffix = matches.length >= limit ? `\n[truncated at ${limit} matches]` : "";
    return capOutput(
      `# ${matches.length} match${matches.length === 1 ? "" : "es"} in ${matchedFiles} file(s), ${scanned} scanned\n` +
        matches.join("\n") +
        suffix +
        skipNote,
    );
  },
});

async function* walk(dir: string, signal: AbortSignal): AsyncGenerator<string, void, void> {
  throwIfAborted(signal);
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (IGNORED_DIRS.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      yield* walk(full, signal);
    } else if (entry.isFile()) {
      yield full;
    }
  }
}

/** Keep long lines readable by centering the 500-char window on the match. */
export function clipMatchLine(line: string, regex: RegExp): string {
  const clean = line.replace(/\r$/, "");
  if (clean.length <= 500) return clean;
  const index = regex.exec(clean)?.index ?? 0;
  const start = Math.max(0, index - 100);
  const piece = clean.slice(start, start + 500);
  return `${start > 0 ? "…" : ""}${piece}${start + 500 < clean.length ? "…" : ""}`;
}

function globToRegExp(pattern: string): RegExp {
  let source = "^";
  for (let i = 0; i < pattern.length; i += 1) {
    const char = pattern[i]!;
    if (char === "*") {
      if (pattern[i + 1] === "*") {
        source += ".*";
        i += 1;
      } else {
        source += "[^/]*";
      }
    } else if (char === "?") {
      source += "[^/]";
    } else if ("\\^$+.|(){}[]".includes(char)) {
      source += `\\${char}`;
    } else {
      source += char;
    }
  }
  return new RegExp(`${source}$`);
}

function isIgnored(relativePath: string): boolean {
  return relativePath.split("/").some((part) => IGNORED_DIRS.has(part));
}

function throwIfAborted(signal: AbortSignal): void {
  if (!signal.aborted) return;
  const error = new Error("Aborted");
  error.name = "AbortError";
  throw error;
}

function capOutput(text: string): string {
  if (Buffer.byteLength(text) <= MAX_OUTPUT_BYTES) return text;
  return `${text.slice(0, MAX_OUTPUT_BYTES)}\n[output truncated at ${MAX_OUTPUT_BYTES} bytes]`;
}
