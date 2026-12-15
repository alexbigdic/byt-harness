import { readFile, realpath, stat } from "node:fs/promises";
import { extname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { z } from "zod";
import { LspClient, type LspDiagnostic, type LspLocation } from "../lsp/client.js";
import { resolveLspServer } from "../lsp/servers.js";
import { defineTool, ToolError } from "./types.js";

const LANGUAGE_BY_EXTENSION: Record<string, string> = {
  c: "c",
  h: "c",
  cc: "cpp",
  cpp: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  hh: "cpp",
  rs: "rust",
  ts: "typescript",
  tsx: "typescriptreact",
  js: "javascript",
  jsx: "javascriptreact",
  mjs: "javascript",
  cjs: "javascript",
  py: "python",
  go: "go",
  json: "json",
  lua: "lua",
  sh: "shellscript",
  md: "markdown",
};

const SEVERITY: Record<number, string> = {
  1: "error",
  2: "warning",
  3: "info",
  4: "hint",
};

const schema = z.object({
  operation: z
    .enum(["diagnostics", "definition", "hover", "references"])
    .describe("LSP query to run on one file"),
  path: z.string().min(1).describe("Source file relative to the workspace root"),
  line: z.number().int().min(1).optional().describe("1-based line (position queries)"),
  column: z.number().int().min(1).optional().describe("1-based column (position queries)"),
  timeout_ms: z
    .number()
    .int()
    .min(500)
    .max(30_000)
    .optional()
    .describe("How long to wait for diagnostics (default 3000)"),
});

export const lspTool = defineTool({
  name: "lsp",
  description:
    "Ask a language server about one file: diagnostics, definition, hover or references. " +
    "Requires a server for the file extension, configured with --lsp <ext>=<command> " +
    "(for example --lsp cpp=clangd). Positions are 1-based line and column.",
  readOnly: false,
  parameters: schema,
  permissionKey: (input) => `lsp:${input.operation}:${input.path}`,
  async execute(input, ctx) {
    const abs = ctx.workspace.resolve(input.path);
    const info = await stat(abs).catch(() => null);
    if (info === null || !info.isFile()) throw new ToolError(`File not found: ${input.path}`);
    const extension = extname(abs).toLowerCase().replace(/^\./, "");
    const server = resolveLspServer(ctx.lspServers, abs);
    if (!server) {
      throw new ToolError(
        `No language server configured for .${extension}; pass --lsp ${extension}=<command>`,
      );
    }
    if (input.operation !== "diagnostics" && (input.line === undefined || input.column === undefined)) {
      throw new ToolError(`${input.operation} requires line and column (1-based)`);
    }

    const real = await realpath(abs);
    const text = await readFile(real, "utf8");
    const lines = text.split("\n");
    if (input.line !== undefined && input.line > lines.length) {
      throw new ToolError(`${input.path} has ${lines.length} lines; line ${input.line} is out of range`);
    }
    const uri = pathToFileURL(real).href;
    const languageId = LANGUAGE_BY_EXTENSION[extension] ?? "plaintext";
    const client = LspClient.start(server.command, server.args, ctx.workspace.root);
    try {
      await client.initialize(pathToFileURL(ctx.workspace.root).href);
      client.notify("textDocument/didOpen", {
        textDocument: { uri, languageId, version: 1, text },
      });

      if (input.operation === "diagnostics") {
        const diagnostics = await client.waitForDiagnostics(uri, input.timeout_ms ?? 3_000);
        const rel = ctx.workspace.relative(real);
        if (diagnostics === undefined) {
          return `No diagnostics reported for ${rel} within ${input.timeout_ms ?? 3_000}ms.`;
        }
        if (diagnostics.length === 0) return `No diagnostics for ${rel}.`;
        return diagnostics
          .map((diagnostic) => formatDiagnostic(diagnostic, rel))
          .join("\n");
      }

      const position = { line: input.line! - 1, character: input.column! - 1 };
      const params = { textDocument: { uri }, position };
      if (input.operation === "definition") {
        const result = await client.request<unknown>("textDocument/definition", params);
        const locations = normalizeLocations(result);
        if (locations.length === 0) return "No definition found.";
        return locations
          .slice(0, 20)
          .map((location) => formatLocation(location, ctx.workspace))
          .join("\n");
      }
      if (input.operation === "hover") {
        const result = await client.request<{ contents?: unknown } | null>(
          "textDocument/hover",
          params,
        );
        const text = hoverText(result?.contents);
        return text ? text : "No hover information.";
      }
      const result = await client.request<unknown>("textDocument/references", {
        ...params,
        context: { includeDeclaration: true },
      });
      const locations = normalizeLocations(result);
      if (locations.length === 0) return "No references found.";
      return [
        `${locations.length} reference${locations.length === 1 ? "" : "s"}:`,
        ...locations.slice(0, 50).map((location) => formatLocation(location, ctx.workspace)),
        ...(locations.length > 50 ? [`[… ${locations.length - 50} more]`] : []),
      ].join("\n");
    } catch (error) {
      const tail = client.stderrTail.trim();
      throw new ToolError(
        `LSP ${input.operation} failed: ${error instanceof Error ? error.message : String(error)}` +
          (tail ? `\n${tail.slice(-2_000)}` : ""),
      );
    } finally {
      await client.dispose();
    }
  },
});

function formatDiagnostic(diagnostic: LspDiagnostic, rel: string): string {
  const severity = SEVERITY[diagnostic.severity ?? 1] ?? "error";
  const line = diagnostic.range.start.line + 1;
  const column = diagnostic.range.start.character + 1;
  const source = diagnostic.source ? ` [${diagnostic.source}]` : "";
  return `${rel}:${line}:${column} ${severity}${source}: ${diagnostic.message}`;
}

function normalizeLocations(result: unknown): LspLocation[] {
  if (!result) return [];
  const items = Array.isArray(result) ? result : [result];
  const locations: LspLocation[] = [];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    if (typeof record.uri === "string" && record.range) {
      locations.push({ uri: record.uri, range: record.range as LspLocation["range"] });
    } else if (typeof record.targetUri === "string" && record.targetRange) {
      locations.push({
        uri: record.targetUri,
        range: record.targetRange as LspLocation["range"],
      });
    }
  }
  return locations;
}

function formatLocation(location: LspLocation, workspace: { root: string; relative(path: string): string }): string {
  let path: string;
  try {
    const file = fileURLToPath(location.uri);
    path = file.startsWith(workspace.root) ? workspace.relative(file) : file;
  } catch {
    path = location.uri;
  }
  const line = location.range.start.line + 1;
  const column = location.range.start.character + 1;
  return `${path}:${line}:${column}`;
}

function hoverText(contents: unknown): string {
  if (typeof contents === "string") return contents;
  if (Array.isArray(contents)) {
    return contents
      .map((item) => (typeof item === "string" ? item : (item as { value?: string })?.value ?? ""))
      .filter(Boolean)
      .join("\n");
  }
  if (contents && typeof contents === "object") {
    const record = contents as { value?: unknown };
    if (typeof record.value === "string") return record.value;
  }
  return "";
}
