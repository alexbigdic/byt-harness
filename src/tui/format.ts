export type MarkdownBlock =
  | { kind: "paragraph"; text: string }
  | { kind: "heading"; text: string; level: number }
  | { kind: "bullet"; text: string }
  | { kind: "quote"; text: string }
  | { kind: "code"; text: string; language?: string }
  | { kind: "rule" };

export interface InlineToken {
  text: string;
  bold?: boolean;
  code?: boolean;
}

export function parseMarkdown(source: string): MarkdownBlock[] {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const blocks: MarkdownBlock[] = [];
  let paragraph: string[] = [];

  const flush = (): void => {
    if (paragraph.length > 0) {
      blocks.push({ kind: "paragraph", text: paragraph.join("\n") });
      paragraph = [];
    }
  };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (/^```/.test(line)) {
      flush();
      const language = line.slice(3).trim() || undefined;
      const code: string[] = [];
      index += 1;
      while (index < lines.length && !/^```/.test(lines[index] ?? "")) {
        code.push(lines[index] ?? "");
        index += 1;
      }
      blocks.push({ kind: "code", text: code.join("\n"), ...(language ? { language } : {}) });
      continue;
    }
    if (line.trim() === "") {
      flush();
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      flush();
      blocks.push({ kind: "heading", level: heading[1]!.length, text: heading[2] ?? "" });
      continue;
    }
    if (/^\s*[-*]\s+/.test(line)) {
      flush();
      blocks.push({ kind: "bullet", text: line.replace(/^\s*[-*]\s+/, "") });
      continue;
    }
    if (/^>\s?/.test(line)) {
      flush();
      blocks.push({ kind: "quote", text: line.replace(/^>\s?/, "") });
      continue;
    }
    if (/^\s*---+\s*$/.test(line)) {
      flush();
      blocks.push({ kind: "rule" });
      continue;
    }
    paragraph.push(line);
  }
  flush();
  return blocks;
}

export function inlineTokens(text: string): InlineToken[] {
  const tokens: InlineToken[] = [];
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    const index = match.index ?? 0;
    if (index > last) tokens.push({ text: text.slice(last, index) });
    const raw = match[0];
    if (raw.startsWith("**")) tokens.push({ text: raw.slice(2, -2), bold: true });
    else tokens.push({ text: raw.slice(1, -1), code: true });
    last = index + raw.length;
  }
  if (last < text.length) tokens.push({ text: text.slice(last) });
  return tokens;
}

export function toolStartText(name: string, input: unknown): string {
  const record = asRecord(input);
  const path = typeof record.path === "string" ? record.path : "";
  switch (name) {
    case "read_file": {
      const offset = typeof record.offset === "number" ? `:${record.offset}` : "";
      const limit = typeof record.limit === "number" ? `+${record.limit}` : "";
      return `read_file ${path}${offset}${limit}`;
    }
    case "list_dir":
      return `list_dir ${path || "."}`;
    case "glob":
      return `glob ${String(record.pattern ?? "")}`;
    case "grep":
      return `grep ${String(record.pattern ?? "")} ${path || "."}`;
    case "write_file": {
      const lines = String(record.content ?? "").split("\n");
      return ["write_file " + path, ...addedLines(lines, 8)].join("\n");
    }
    case "edit_file": {
      const oldLines = String(record.old_string ?? "").split("\n");
      const newLines = String(record.new_string ?? "").split("\n");
      return [
        `edit_file ${path}${record.replace_all ? " (all)" : ""}`,
        ...removedLines(oldLines, 6),
        ...addedLines(newLines, 6),
      ].join("\n");
    }
    case "run_command":
      return `run_command $ ${String(record.command ?? "")}`;
    case "todo_write":
      return "todo_write";
    case "subagent":
      return `subagent ${String(record.description ?? "")}`;
    default:
      return `${name} ${clip(JSON.stringify(input ?? {}), 180)}`;
  }
}

export function toolResultText(content: string, maxLines = 6): string {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  const shown = lines.slice(0, maxLines);
  if (lines.length > maxLines) shown.push(`… +${lines.length - maxLines} lines`);
  return shown.join("\n");
}

export function approvalText(summary: string, maxLines: number): string {
  const lines = summary.replace(/\r\n/g, "\n").split("\n");
  if (lines.length <= maxLines) return lines.join("\n");
  return [...lines.slice(0, maxLines - 1), `… +${lines.length - maxLines + 1} lines`].join("\n");
}

export function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, Math.max(0, max - 1))}…`;
}

export function firstLine(text: string, max: number): string {
  return clip(text.split("\n")[0] ?? "", max);
}

function asRecord(input: unknown): Record<string, unknown> {
  return typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
}

function addedLines(lines: string[], max: number): string[] {
  const shown = lines.slice(0, max).map((line) => `+ ${line}`);
  if (lines.length > max) shown.push(`+ … +${lines.length - max} lines`);
  return shown;
}

function removedLines(lines: string[], max: number): string[] {
  const shown = lines.slice(0, max).map((line) => `- ${line}`);
  if (lines.length > max) shown.push(`- … +${lines.length - max} lines`);
  return shown;
}
