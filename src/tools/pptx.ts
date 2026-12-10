import { dirname } from "node:path";
import { mkdir, stat } from "node:fs/promises";
import { z } from "zod";
import { buildPptx } from "../office/pptx-write.js";
import { atomicWrite } from "./fs.js";
import { defineTool, ToolError } from "./types.js";

const MAX_PPTX_BYTES = 20 * 1024 * 1024;

const schema = z.object({
  path: z.string().min(1).describe("Destination .pptx path relative to the workspace root"),
  slides: z
    .array(
      z.object({
        title: z.string().min(1).describe("Slide title"),
        bullets: z.array(z.string()).optional().describe("Optional body bullets"),
      }),
    )
    .min(1)
    .describe("Slides in order"),
});

export const writePptxTool = defineTool({
  name: "write_pptx",
  description:
    "Create a simple wide-screen PowerPoint presentation. Each slide has a title and " +
    "optional bullet points; text is written literally (not as formulas). Parent " +
    "directories are created and the write is atomic.",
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
