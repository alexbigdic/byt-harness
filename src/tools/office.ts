import { mkdir, stat } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";
import { buildXlsx } from "../office/xlsx-write.js";
import { parseJsonArray } from "./coerce.js";
import { atomicWrite } from "./fs.js";
import { defineTool, ToolError } from "./types.js";

const formulaCellSchema = z.object({
  formula: z.string().min(1).describe("Formula without or with a leading =, e.g. SUM(A1:A3)"),
  value: z
    .union([z.string(), z.number()])
    .optional()
    .describe("Optional cached result for readers that do not recalculate"),
});
const cellSchema = z.union([z.string(), z.number(), z.boolean(), z.null(), formulaCellSchema]);
const rowsSchema = z.preprocess(parseJsonArray, z.array(z.array(cellSchema)).min(1));
const sheetSchema = z.object({
  sheet: z.string().optional().describe("Worksheet name"),
  column_widths: z
    .array(z.number().positive().max(200))
    .optional()
    .describe("Optional column widths in Excel units"),
  rows: rowsSchema
    .describe("Row-major cells: strings, numbers, null for empty, or {formula, value?} for a formula"),
});
const legacySchema = z.object({
  path: z.string().min(1).describe("Destination .xlsx path relative to the workspace"),
  sheet: z.string().optional().describe("Worksheet name (default: Sheet1)"),
  rows: rowsSchema.describe(
    "Row-major cells: strings, numbers, null for empty, or {formula, value?} for a formula",
  ),
});
const multiSchema = z.object({
  path: z.string().min(1).describe("Destination .xlsx path relative to the workspace"),
  sheets: z
    .preprocess(parseJsonArray, z.array(sheetSchema).min(1))
    .describe("Worksheets, each with a name and row-major cells"),
});
const schema = z.union([legacySchema, multiSchema]);

export const writeXlsxTool = defineTool({
  name: "write_xlsx",
  description:
    "Create an .xlsx spreadsheet from row-major data. Provide `rows` for one sheet, " +
    "or `sheets` (an array of {sheet, rows}) for multiple named worksheets. " +
    "Strings are written literally (not as formulas); null leaves a cell empty. " +
    "To add a formula, use a cell object {formula:'SUM(A1:A3)', value?}; the optional " +
    "value is cached so readers that do not recalculate still show a result.",
  readOnly: false,
  parameters: schema,
  permissionKey: (input) => `write_xlsx:${input.path}`,
  preview(input, workspace) {
    const count = "sheets" in input ? input.sheets.length : 1;
    const rows = "sheets" in input
      ? input.sheets.reduce((sum, sheet) => sum + sheet.rows.length, 0)
      : input.rows.length;
    return `write_xlsx ${workspace.relative(workspace.resolve(input.path))} (${count} sheet(s), ${rows} rows)`;
  },
  async execute(input, ctx) {
    if (!input.path.toLowerCase().endsWith(".xlsx")) {
      throw new ToolError("write_xlsx requires a .xlsx path");
    }
    const abs = ctx.workspace.resolve(input.path);
    const info = await stat(abs).catch(() => null);
    if (info?.isDirectory()) throw new ToolError(`Path is a directory: ${input.path}`);
    let data: Buffer;
    let rowCount: number;
    let sheetCount: number;
    try {
      if ("sheets" in input) {
        data = buildXlsx({ sheets: input.sheets });
        rowCount = input.sheets.reduce((sum, sheet) => sum + sheet.rows.length, 0);
        sheetCount = input.sheets.length;
      } else {
        data = buildXlsx({ sheet: input.sheet, rows: input.rows });
        rowCount = input.rows.length;
        sheetCount = 1;
      }
    } catch (error) {
      throw new ToolError(`Cannot build XLSX: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (data.length > 20 * 1024 * 1024) {
      throw new ToolError("Generated XLSX exceeds the 20 MiB limit");
    }
    await mkdir(dirname(abs), { recursive: true });
    await atomicWrite(abs, data);
    return `Wrote ${data.length} bytes to ${ctx.workspace.relative(abs)} (${sheetCount} sheet(s), ${rowCount} rows).`;
  },
});
