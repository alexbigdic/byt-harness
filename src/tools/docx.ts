import { mkdir, readFile, stat } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";
import { buildDocx, type DocxBlock, type DocxImageBlock } from "../office/docx-write.js";
import { imageInfo } from "../office/image-size.js";
import { atomicWrite } from "./fs.js";
import { defineTool, ToolError, type ToolContext } from "./types.js";

const headingLevel = z.union([
  z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5), z.literal(6),
]);

const alignSchema = z.enum(["left", "center", "right", "justify"]);

const imageBlockSchema = z.object({
  type: z.literal("image"),
  path: z.string().min(1).describe("Image path relative to the workspace root"),
  width_inches: z.number().positive().max(9).optional().describe("Display width (default 5)"),
  height_inches: z.number().positive().max(9).optional().describe("Display height (keeps aspect ratio by default)"),
  alt: z.string().optional().describe("Alternative text"),
  align: z.enum(["left", "center", "right"]).optional().describe("Horizontal alignment"),
});

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

type ToolImageBlock = z.infer<typeof imageBlockSchema>;
type ToolDocxBlock = Exclude<DocxBlock, DocxImageBlock> | ToolImageBlock;

const blockSchema: z.ZodType<ToolDocxBlock> = z.lazy(() =>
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
    imageBlockSchema,
  ]),
);

const schema = z.object({
  path: z.string().min(1).describe("Destination .docx path relative to the workspace"),
  content: z
    .union([z.string(), z.array(blockSchema)])
    .describe(
      "Either plain text (each non-empty line becomes a paragraph) or an array of " +
      "structured blocks: paragraph, heading(level 1-6), bullet(level 0-4), numbered, " +
      "table(rows, optional header), rule, page_break, image(path). Use structured blocks for headings, lists, tables and images.",
    ),
  page: z
    .object({
      margin_inches: z.number().min(0).max(3).optional().describe("Uniform margin (default 1)"),
      orientation: z.enum(["portrait", "landscape"]).optional(),
      width_inches: z.number().min(3).max(30).optional().describe("Page width (default 8.5)"),
      height_inches: z.number().min(3).max(30).optional().describe("Page height (default 11)"),
      header: z.string().max(500).optional().describe("Header text on every page"),
      footer: z.string().max(500).optional().describe("Footer text on every page"),
      page_numbers: z.boolean().optional().describe("Add a page number field to the footer"),
      cover: z
        .object({
          title: z.string().min(1),
          subtitle: z.string().optional(),
          author: z.string().optional(),
          date: z.string().optional(),
        })
        .optional()
        .describe("Insert a title page before the content"),
    })
    .optional()
    .describe("Optional page size, orientation, margins, header/footer and cover page"),
  theme: z
    .object({
      font_family: z.string().optional().describe("Default font family"),
      base_size_pt: z.number().min(6).max(48).optional().describe("Default font size in points"),
      accent_color: z.string().regex(/^#?[0-9A-Fa-f]{6}$/).optional().describe("Heading color, RRGGBB"),
    })
    .optional()
    .describe("Optional document theme"),
});

/**
 * Models sometimes serialize the structured block array into a JSON string.
 * The `content` union would then treat it as plain text and silently write the
 * JSON as one paragraph, so recover a valid block array instead.
 */
export function normalizeDocxContent<T extends { type: string }>(
  content: string | T[],
): string | T[] {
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
    (item): item is T =>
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
    "{type:'rule'}, {type:'page_break'}, {type:'image', path, width_inches?, height_inches?, alt?, align?}. " +
    "Page setup can be changed with page: {margin_inches?, orientation?, width_inches?, height_inches?}.",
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
      const content = normalizeDocxContent(input.content);
      const page = input.page
        ? {
            marginInches: input.page.margin_inches,
            orientation: input.page.orientation,
            widthInches: input.page.width_inches,
            heightInches: input.page.height_inches,
            header: input.page.header,
            footer: input.page.footer,
            pageNumbers: input.page.page_numbers,
            cover: input.page.cover,
          }
        : {};
      const theme = input.theme
        ? {
            fontFamily: input.theme.font_family,
            baseSizePt: input.theme.base_size_pt,
            accentColor: input.theme.accent_color,
          }
        : {};
      data =
        typeof content === "string"
          ? buildDocx(content, page, theme)
          : buildDocx(
              await Promise.all(content.map((block) => toBuilderBlock(block, ctx))),
              page,
              theme,
            );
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

async function toBuilderBlock(block: ToolDocxBlock, ctx: ToolContext): Promise<DocxBlock> {
  if (block.type !== "image") return block;
  const abs = ctx.workspace.resolve(block.path);
  const info = await stat(abs).catch(() => null);
  if (info === null || !info.isFile()) throw new ToolError(`Image not found: ${block.path}`);
  if (info.size > MAX_IMAGE_BYTES) {
    throw new ToolError(`Image is too large (${info.size} bytes; max ${MAX_IMAGE_BYTES})`);
  }
  const data = await readFile(abs);
  return {
    type: "image",
    data,
    mime: imageInfo(data).mime,
    ...(block.width_inches !== undefined ? { widthInches: block.width_inches } : {}),
    ...(block.height_inches !== undefined ? { heightInches: block.height_inches } : {}),
    ...(block.alt !== undefined ? { alt: block.alt } : {}),
    ...(block.align !== undefined ? { align: block.align } : {}),
  };
}
