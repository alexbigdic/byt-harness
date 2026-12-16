import { createZip } from "./zip-write.js";

const MAX_ROWS = 10_000;
const MAX_COLUMNS = 200;
const MAX_SHEETS = 50;
const INVALID_SHEET_CHARS = /[\[\]:*?/\\]/g;

/** Explicit formula cell. Strings are always written literally, never as formulas. */
export interface XlsxFormulaCell {
  formula: string;
  /** Cached result so readers that do not recalculate still show a value. */
  value?: string | number;
}

export type XlsxCell = string | number | boolean | null | XlsxFormulaCell;

export interface XlsxRowsInput {
  sheet?: string;
  rows: XlsxCell[][];
  /** Optional column widths in Excel units; otherwise sized from the content. */
  column_widths?: number[];
}

export interface XlsxSheetsInput {
  sheets: XlsxRowsInput[];
}

type XlsxInput = XlsxRowsInput | XlsxSheetsInput;

function isSheetsInput(input: XlsxInput): input is XlsxSheetsInput {
  return Array.isArray((input as XlsxSheetsInput).sheets);
}

/** Build an XLSX workbook from one or more named worksheets. */
export function buildXlsx(input: XlsxInput): Buffer {
  const sheetInputs = isSheetsInput(input)
    ? input.sheets
    : [{ sheet: input.sheet, rows: input.rows }];
  if (sheetInputs.length === 0) throw new Error("XLSX needs at least one sheet");
  if (sheetInputs.length > MAX_SHEETS) throw new Error(`XLSX sheet limit is ${MAX_SHEETS}`);

  const usedNames = new Set<string>();
  const sheets = sheetInputs.map((sheetInput, sheetIndex) => {
    validateRows(sheetInput.rows);
    const rowsXml = renderRows(sheetInput.rows);
    const colsXml = renderColumns(sheetInput.rows, sheetInput.column_widths);
    const rawName = sheetInput.sheet ?? (sheetInputs.length === 1 ? "Sheet1" : `Sheet${sheetIndex + 1}`);
    let name = sanitizeSheetName(rawName);
    while (usedNames.has(name.toLowerCase())) {
      name = `${name.slice(0, 28)}_${usedNames.size + 1}`.slice(0, 31);
    }
    usedNames.add(name.toLowerCase());
    return {
      name,
      rowsXml,
      colsXml,
      relId: `rId${sheetIndex + 1}`,
      file: `sheet${sheetIndex + 1}.xml`,
    };
  });

  const overrides = sheets
    .map(
      (sheet, index) =>
        `<Override PartName="/xl/worksheets/${sheet.file}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
    )
    .join("");
  const sheetTags = sheets
    .map(
      (sheet, index) =>
        `<sheet name="${xmlEscape(sheet.name)}" sheetId="${index + 1}" r:id="${sheet.relId}"/>`,
    )
    .join("");
  const relTags = sheets
    .map(
      (sheet, index) =>
        `<Relationship Id="${sheet.relId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/${sheet.file}"/>`,
    )
    .join("");

  const parts = [
    {
      name: "[Content_Types].xml",
      data:
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
        overrides +
        "</Types>",
    },
    {
      name: "_rels/.rels",
      data:
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
        "</Relationships>",
    },
    {
      name: "xl/workbook.xml",
      data:
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
        `<sheets>${sheetTags}</sheets>` +
        "</workbook>",
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      data:
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        relTags +
        "</Relationships>",
    },
    ...sheets.map((sheet) => ({
      name: `xl/worksheets/${sheet.file}`,
      data:
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
        `${sheet.colsXml}<sheetData>${sheet.rowsXml}</sheetData></worksheet>`,
    })),
  ];

  return createZip(parts);
}

function validateRows(rows: XlsxCell[][]): void {
  if (rows.length === 0) throw new Error("XLSX needs at least one row");
  if (rows.length > MAX_ROWS) throw new Error(`XLSX row limit is ${MAX_ROWS}`);
  const columns = Math.max(...rows.map((row) => row.length));
  if (columns === 0) throw new Error("XLSX needs at least one column");
  if (columns > MAX_COLUMNS) throw new Error(`XLSX column limit is ${MAX_COLUMNS}`);
}

function renderRows(rows: XlsxCell[][]): string {
  return rows
    .map((row, rowIndex) => {
      const cells = row
        .map((value, columnIndex) => {
          if (value === null || value === "") return "";
          const ref = `${columnName(columnIndex + 1)}${rowIndex + 1}`;
          if (typeof value === "object") {
            const formula = value.formula.replace(/^=/, "");
            if (!formula) throw new Error(`Empty formula at ${ref}`);
            const isStringResult = typeof value.value === "string";
            const cached =
              value.value === undefined
                ? ""
                : typeof value.value === "number"
                  ? `<v>${value.value}</v>`
                  : `<v>${xmlEscape(value.value)}</v>`;
            // A cached string result for a formula requires t="str"; otherwise
            // spreadsheets interpret the value as a malformed number (#VALUE!).
            const typeAttr = isStringResult ? ' t="str"' : "";
            return `<c r="${ref}"${typeAttr}><f>${xmlEscape(formula)}</f>${cached}</c>`;
          }
          if (typeof value === "number") {
            if (!Number.isFinite(value)) throw new Error(`Invalid number at ${ref}`);
            return `<c r="${ref}"><v>${value}</v></c>`;
          }
          if (typeof value === "boolean") {
            return `<c r="${ref}" t="b"><v>${value ? 1 : 0}</v></c>`;
          }
          return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xmlEscape(value)}</t></is></c>`;
        })
        .join("");
      return `<row r="${rowIndex + 1}">${cells}</row>`;
    })
    .join("");
}

/** Size columns from the longest cell text so the workbook is readable as-is. */
export function renderColumns(rows: XlsxCell[][], widths?: number[]): string {
  const columns = Math.max(0, ...rows.map((row) => row.length));
  if (columns === 0) return "";
  const entries: string[] = [];
  for (let index = 0; index < columns; index += 1) {
    const explicit = widths?.[index];
    let width = explicit;
    if (width === undefined) {
      let longest = 8;
      for (const row of rows) {
        const cell = row[index];
        if (cell === null || cell === undefined) continue;
        const text =
          typeof cell === "object" ? String(cell.value ?? cell.formula) : String(cell);
        longest = Math.max(longest, Math.min(60, text.length + 2));
      }
      width = longest;
    }
    if (!Number.isFinite(width) || width <= 0) continue;
    entries.push(
      `<col min="${index + 1}" max="${index + 1}" width="${Math.round(width * 100) / 100}" customWidth="1"/>`,
    );
  }
  return entries.length > 0 ? `<cols>${entries.join("")}</cols>` : "";
}

function sanitizeSheetName(name: string | undefined): string {
  const cleaned = (name ?? "Sheet1").replace(INVALID_SHEET_CHARS, "_").trim().slice(0, 31);
  return cleaned || "Sheet1";
}

function columnName(index: number): string {
  let value = index;
  let result = "";
  while (value > 0) {
    value -= 1;
    result = String.fromCharCode(65 + (value % 26)) + result;
    value = Math.floor(value / 26);
  }
  return result;
}

function xmlEscape(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}
