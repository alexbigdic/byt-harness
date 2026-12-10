import { mkdir, stat } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";
import { buildDocx } from "../office/docx-write.js";
import { atomicWrite } from "./fs.js";
import { defineTool, ToolError } from "./types.js";

const schema = z.object({
  path: z.string().min(1).describe("Destination .docx path relative to the workspace"),
  text: z.string().min(1).describe("Plain text; each non-empty line becomes a paragraph"),
});

export const writeDocxTool = defineTool({
  name: "write_docx",
  description:
    "Create a simple .docx document from plain text. Each non-empty line becomes a paragraph; " +
    "no headings, tables, or inline formatting are generated.",
  readOnly: false,
  parameters: schema,
  permissionKey: (input) => `write_docx:${input.path}`,
  preview(input, workspace) {
    return `write_docx ${workspace.relative(workspace.resolve(input.path))} (${input.text.length} chars)`;
  },
  async execute(input, ctx) {
    if (!input.path.toLowerCase().endsWith(".docx")) {
      throw new ToolError("write_docx requires a .docx path");
    }
    const abs = ctx.workspace.resolve(input.path);
    const info = await stat(abs).catch(() => null);
    if (info?.isDirectory()) throw new ToolError(`Path is a directory: ${input.path}`);
    const data = buildDocx(input.text);
    if (data.length > 20 * 1024 * 1024) {
      throw new ToolError("Generated DOCX exceeds the 20 MiB limit");
    }
    await mkdir(dirname(abs), { recursive: true });
    await atomicWrite(abs, data);
    return `Wrote ${data.length} bytes to ${ctx.workspace.relative(abs)}.`;
  },
});
