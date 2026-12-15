import { mkdir, stat } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";
import { buildDocx, type DocxBlock } from "../office/docx-write.js";
import { atomicWrite } from "./fs.js";
import { defineTool, ToolError } from "./types.js";

const headingLevel = z.union([
  z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5), z.literal(6),
]);

const alignSchema = z.enum(["left", "center", "right", "justify"]);

const blockSchema: z.ZodType<DocxBlock> = z.lazy(() =>
  z.discriminatedUnion("type", [
    z.object({ type: z.literal("paragraph"), text: z.string(), align: alignSchema.optional() }),
    z.object({
      type: z.literal("heading"),
      text: z.string(),
      level: headingLevel.optional(),
      align: alignSchema.optional(),
    }),
    z.object({ type: z.literal("bullet"), text: z.string(), level: z.number().int().min(0).max(4).optional() }),
    z.object({ type: z.literal("numbered"), text: z.string(), number: z.number().int().min(1).optional() }),
    z.object({
      type: z.literal("table"),
      rows: z.array(z.array(z.string())).min(1),
      header: z.boolean().optional(),
    }),
    z.object({ type: z.literal("rule") }),
    z.object({ type: z.literal("page_break") }),
  ]),
);

const schema = z.object({
  path: z.string().min(1).describe("Destination .docx path relative to the workspace"),
  content: z
    .union([z.string(), z.array(blockSchema)])
    .describe(
      "Either plain text (each non-empty line becomes a paragraph) or an array of " +
      "structured blocks: paragraph, heading(level 1-6), bullet(level 0-4), numbered, " +
      "table(rows, optional header), rule, page_break. Use structured blocks for headings, lists and tables.",
    ),
});

/**
 * Models sometimes serialize the structured block array into a JSON string.
 * The `content` union would then treat it as plain text and silently write the
 * JSON as one paragraph, so recover a valid block array instead.
 */
export function normalizeDocxContent(content: string | DocxBlock[]): string | DocxBlock[] {
  if (typeof content !== "string") return content;
  const trimmed = content.trim();
  if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) return content;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return content;
  }
  if (!Array.isArray(parsed) || parsed.length === 0) return content;
  const blocks = parsed.filter(
    (item): item is DocxBlock =>
      typeof item === "object" && item !== null && typeof (item as { type?: unknown }).type === "string",
  );
  return blocks.length === parsed.length ? blocks : content;
}

export const writeDocxTool = defineTool({
  name: "write_docx",
  description:
    "Create a rich .docx document. Pass plain text for simple paragraphs, or an array of " +
    "structured blocks to produce headings, bullet/numbered lists, tables and horizontal " +
    "rules and page breaks. Structured block shape: {type:'heading', text, level?, align?}, " +
    "{type:'bullet', text, level?}, {type:'numbered', text, number?}, " +
    "{type:'table', rows:string[][], header?}, {type:'paragraph', text, align?}, " +
    "{type:'rule'}, {type:'page_break'}.",
  readOnly: false,
  parameters: schema,
  permissionKey: (input) => `write_docx:${input.path}`,
  preview(input, workspace) {
    const detail =
      typeof input.content === "string"
        ? `${input.content.length} chars`
        : `${input.content.length} block${input.content.length === 1 ? "" : "s"}`;
    return `write_docx ${workspace.relative(workspace.resolve(input.path))} (${detail})`;
  },
  async execute(input, ctx) {
    if (!input.path.toLowerCase().endsWith(".docx")) {
      throw new ToolError("write_docx requires a .docx path");
    }
    const abs = ctx.workspace.resolve(input.path);
    const info = await stat(abs).catch(() => null);
    if (info?.isDirectory()) throw new ToolError(`Path is a directory: ${input.path}`);
    let data: Buffer;
    try {
      data = buildDocx(normalizeDocxContent(input.content));
    } catch (error) {
      throw new ToolError(error instanceof Error ? error.message : String(error));
    }
    if (data.length > 20 * 1024 * 1024) {
      throw new ToolError("Generated DOCX exceeds the 20 MiB limit");
    }
    await mkdir(dirname(abs), { recursive: true });
    await atomicWrite(abs, data);
    return `Wrote ${data.length} bytes to ${ctx.workspace.relative(abs)}.`;
  },
});
