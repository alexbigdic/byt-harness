import { mkdir, stat } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";
import { buildXlsx } from "../office/xlsx-write.js";
import { atomicWrite } from "./fs.js";
import { defineTool, ToolError } from "./types.js";

const cellSchema = z.union([z.string(), z.number(), z.null()]);
const schema = z.object({
  path: z.string().min(1).describe("Destination .xlsx path relative to the workspace"),
  sheet: z.string().optional().describe("Worksheet name (default: Sheet1)"),
  rows: z
    .array(z.array(cellSchema))
    .min(1)
    .describe("Row-major cells; strings, numbers, or null for an empty cell"),
});

export const writeXlsxTool = defineTool({
  name: "write_xlsx",
  description:
    "Create a .xlsx spreadsheet with one worksheet from row-major data. " +
    "Strings are written literally (not as formulas); null leaves a cell empty.",
  readOnly: false,
  parameters: schema,
  permissionKey: (input) => `write_xlsx:${input.path}`,
  preview(input, workspace) {
    return `write_xlsx ${workspace.relative(workspace.resolve(input.path))} (${input.rows.length} rows)`;
  },
  async execute(input, ctx) {
    if (!input.path.toLowerCase().endsWith(".xlsx")) {
      throw new ToolError("write_xlsx requires a .xlsx path");
    }
    const abs = ctx.workspace.resolve(input.path);
    const info = await stat(abs).catch(() => null);
    if (info?.isDirectory()) throw new ToolError(`Path is a directory: ${input.path}`);
    const data = buildXlsx({ sheet: input.sheet, rows: input.rows });
    if (data.length > 20 * 1024 * 1024) {
      throw new ToolError("Generated XLSX exceeds the 20 MiB limit");
    }
    await mkdir(dirname(abs), { recursive: true });
    await atomicWrite(abs, data);
    return `Wrote ${data.length} bytes to ${ctx.workspace.relative(abs)} (${input.rows.length} rows).`;
  },
});
