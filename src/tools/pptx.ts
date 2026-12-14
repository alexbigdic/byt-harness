import { dirname } from "node:path";
import { mkdir, stat } from "node:fs/promises";
import { z } from "zod";
import { buildPptx } from "../office/pptx-write.js";
import { parseJsonArray } from "./coerce.js";
import { atomicWrite } from "./fs.js";
import { defineTool, ToolError } from "./types.js";

const MAX_PPTX_BYTES = 20 * 1024 * 1024;

const schema = z.object({
  path: z.string().min(1).describe("Destination .pptx path relative to the workspace root"),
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
              }),
            ]),
          )
          .optional()
          .describe("Body bullets as strings or {text, level?, bold?} objects"),
        table: z
          .object({
            rows: z.array(z.array(z.string())).min(1).describe("Table rows in order"),
            header: z.boolean().optional().describe("Shade and bold the first row"),
          })
          .optional()
          .describe("Optional table rendered beneath the bullets"),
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
    "table ({rows, header?}), and speaker notes. Parent directories are created and the " +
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
    const data = await buildPptx({ slides: input.slides });
    if (data.length > MAX_PPTX_BYTES) {
      throw new ToolError(`Generated PPTX is too large (${data.length} bytes; max ${MAX_PPTX_BYTES})`);
    }
    await mkdir(dirname(abs), { recursive: true });
    await atomicWrite(abs, data);
    return `Wrote ${data.length} bytes to ${ctx.workspace.relative(abs)}.`;
  },
});
