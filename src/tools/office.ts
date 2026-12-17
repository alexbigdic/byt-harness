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
const styleSchema = z.object({
  bold: z.boolean().optional(),
  italic: z.boolean().optional(),
  color: z.string().regex(/^#?[0-9A-Fa-f]{6}$/).optional().describe("Font color, RRGGBB"),
  fill: z.string().regex(/^#?[0-9A-Fa-f]{6}$/).optional().describe("Solid background, RRGGBB"),
  format: z
    .enum(["integer", "decimal", "currency", "percent"])
    .or(z.string().min(1))
    .optional()
    .describe("Named format or an Excel number-format code"),
});
const styledCellSchema = z.object({
  value: z.union([z.string(), z.number(), z.boolean(), z.null()]),
  style: styleSchema.optional(),
  link: z.string().url().startsWith("http").optional().describe("External hyperlink target"),
});
const cellSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.null(),
  formulaCellSchema,
  styledCellSchema,
]);
const chartSchema = z.object({
  type: z.enum(["bar", "line", "pie"]),
  title: z.string().optional(),
  seriesName: z.string().optional(),
  categories: z.array(z.string()).min(1).max(50),
  values: z.array(z.number()).min(1).max(50),
  position: z.string().optional().describe('Top-left anchor such as "E2"'),
});
const rowsSchema = z.preprocess(parseJsonArray, z.array(z.array(cellSchema)).min(1));
const sheetSchema = z.object({
  sheet: z.string().optional().describe("Worksheet name"),
  column_widths: z
    .array(z.number().positive().max(200))
    .optional()
    .describe("Optional column widths in Excel units"),
  rows: rowsSchema
    .describe("Row-major cells: strings, numbers, null for empty, or {formula, value?} for a formula"),
  chart: chartSchema.optional().describe("Optional bar/line/pie chart anchored on this sheet"),
  merges: z.array(z.string()).optional().describe('Merged ranges such as ["A1:C1"]'),
  freeze: z.string().optional().describe('Freeze panes at a cell such as "A2" or "B2"'),
});
const legacySchema = z.object({
  path: z.string().min(1).describe("Destination .xlsx path relative to the workspace"),
  sheet: z.string().optional().describe("Worksheet name (default: Sheet1)"),
  rows: rowsSchema.describe(
    "Row-major cells: strings, numbers, null for empty, or {formula, value?} for a formula",
  ),
  column_widths: z.array(z.number()).optional().describe("Explicit widths per column"),
  chart: chartSchema.optional().describe("Optional bar/line/pie chart anchored on this sheet"),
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
    "value is cached so readers that do not recalculate still show a result. Style a cell " +
    "with {value, style:{bold?, italic?, color?, fill?, format?}}; add a chart with " +
    "{type:'bar'|'line'|'pie', categories, values, title?, seriesName?, position?}.",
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
        data = buildXlsx({
          sheet: input.sheet,
          rows: input.rows,
          column_widths: input.column_widths,
          chart: input.chart,
        });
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
