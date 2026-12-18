import { dirname } from "node:path";
import { mkdir, readFile, stat } from "node:fs/promises";
import { z } from "zod";
import { imageInfo } from "../office/image-size.js";
import { buildPptx, type PptxImage, type PptxSlideInput } from "../office/pptx-write.js";
import { parseJsonArray } from "./coerce.js";
import { atomicWrite } from "./fs.js";
import { defineTool, ToolError } from "./types.js";

const MAX_PPTX_BYTES = 20 * 1024 * 1024;

const schema = z.object({
  path: z.string().min(1).describe("Destination .pptx path relative to the workspace root"),
  theme: z
    .object({
      heading_font: z.string().optional().describe("Font for titles"),
      body_font: z.string().optional().describe("Font for body text"),
      accent_color: z.string().regex(/^#?[0-9A-Fa-f]{6}$/).optional().describe("Title color, RRGGBB"),
    })
    .optional()
    .describe("Optional presentation theme"),
  slides: z
    .preprocess(parseJsonArray, z.array(
      z.object({
        title: z.string().min(1).describe("Slide title"),
        subtitle: z.string().optional().describe("Optional subtitle beneath the title"),
        bullets: z
          .array(
            z.union([
              z.string(),
              z.object({
                text: z.string().describe("Bullet text"),
                level: z.number().int().min(0).max(4).optional().describe("Nesting depth, 0-based"),
                bold: z.boolean().optional().describe("Render in bold"),
                link: z
                  .string()
                  .url()
                  .startsWith("http")
                  .optional()
                  .describe("External hyperlink URL"),
              }),
            ]),
          )
          .optional()
          .describe("Body bullets as strings or {text, level?, bold?, link?} objects"),
        table: z
          .object({
            rows: z.array(z.array(z.string())).min(1).describe("Table rows in order"),
            header: z.boolean().optional().describe("Shade and bold the first row"),
          })
          .optional()
          .describe("Optional table rendered beneath the bullets"),
        images: z
          .array(
            z.object({
              path: z.string().min(1).describe("Image path relative to the workspace root"),
              x: z.number().min(0).max(13).optional().describe("Left position in inches"),
              y: z.number().min(0).max(7.5).optional().describe("Top position in inches"),
              w: z.number().positive().max(13).optional().describe("Width in inches"),
              h: z.number().positive().max(7.5).optional().describe("Height in inches"),
              alt: z.string().optional().describe("Alternative text"),
            }),
          )
          .max(4)
          .optional()
          .describe("Images to place on the slide"),
        chart: z
          .object({
            type: z.enum(["bar", "line", "pie"]),
            title: z.string().optional(),
            seriesName: z.string().optional(),
            categories: z.array(z.string()).min(1).max(50),
            values: z.array(z.number()).min(1).max(50),
          })
          .optional()
          .describe("Simple chart; categories and values must have equal length"),
        notes: z.string().optional().describe("Speaker notes (not visible on the slide)"),
      }),
    ).min(1))
    .describe("Slides in order"),
});

export const writePptxTool = defineTool({
  name: "write_pptx",
  description:
    "Create a wide-screen PowerPoint presentation. Each slide supports a title, optional " +
    "subtitle, bullets (plain strings or {text, level?, bold?} for nesting), an optional " +
    "table ({rows, header?}), images ({path, x?, y?, w?, h?, alt?}) and a simple " +
    "bar/line/pie chart, plus speaker notes. Parent directories are created and the " +
    "write is atomic.",
  readOnly: false,
  parameters: schema,
  permissionKey: (input) => `write_pptx:${input.path}`,
  async preview(input) {
    const count = input.slides.length;
    const titles = input.slides.map((slide) => `- ${slide.title}`).join("\n");
    return `write_pptx ${input.path} (${count} slide${count === 1 ? "" : "s"})\n${titles}`;
  },
  async execute(input, ctx) {
    if (!input.path.toLowerCase().endsWith(".pptx")) {
      throw new ToolError("write_pptx requires a .pptx path");
    }
    const abs = ctx.workspace.resolve(input.path);
    const info = await stat(abs).catch(() => null);
    if (info?.isDirectory()) throw new ToolError(`Path is a directory: ${input.path}`);
    const slides: PptxSlideInput[] = await Promise.all(
      input.slides.map(async (slide) => {
        const images: PptxImage[] = [];
        for (const image of slide.images ?? []) {
          const imageAbs = ctx.workspace.resolve(image.path);
          const imageInfoStat = await stat(imageAbs).catch(() => null);
          if (imageInfoStat === null || !imageInfoStat.isFile()) {
            throw new ToolError(`Image not found: ${image.path}`);
          }
          if (imageInfoStat.size > 10 * 1024 * 1024) {
            throw new ToolError(`Image is too large: ${image.path}`);
          }
          const bytes = await readFile(imageAbs);
          const info = imageInfo(bytes);
          images.push({
            data: bytes,
            extension: info.extension,
            ...(image.x !== undefined ? { x: image.x } : {}),
            ...(image.y !== undefined ? { y: image.y } : {}),
            ...(image.w !== undefined ? { w: image.w } : {}),
            ...(image.h !== undefined ? { h: image.h } : {}),
            ...(image.alt !== undefined ? { alt: image.alt } : {}),
          });
        }
        const { images: _toolImages, ...rest } = slide;
        return { ...rest, ...(images.length > 0 ? { images } : {}) };
      }),
    );
    const data = await buildPptx({
      slides,
      theme: input.theme
        ? {
            headingFont: input.theme.heading_font,
            bodyFont: input.theme.body_font,
            accentColor: input.theme.accent_color?.replace(/^#/, ""),
          }
        : undefined,
    });
    if (data.length > MAX_PPTX_BYTES) {
      throw new ToolError(`Generated PPTX is too large (${data.length} bytes; max ${MAX_PPTX_BYTES})`);
    }
    await mkdir(dirname(abs), { recursive: true });
    await atomicWrite(abs, data);
    return `Wrote ${data.length} bytes to ${ctx.workspace.relative(abs)}.`;
  },
});
