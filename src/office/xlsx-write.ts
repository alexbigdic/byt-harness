import { createZip } from "./zip-write.js";

const MAX_ROWS = 10_000;
const MAX_COLUMNS = 200;
const MAX_SHEETS = 50;
const MAX_CHART_POINTS = 50;
const INVALID_SHEET_CHARS = /[\[\]:*?/\\]/g;

export interface XlsxFormulaCell {
  formula: string;
  value?: string | number;
}

export type XlsxCellFormat = "integer" | "decimal" | "currency" | "percent" | (string & {});

export interface XlsxCellStyle {
  bold?: boolean;
  italic?: boolean;
  /** Font color as RRGGBB. */
  color?: string;
  /** Solid background as RRGGBB. */
  fill?: string;
  /** Named format or a raw Excel number-format code. */
  format?: XlsxCellFormat;
}

export interface XlsxStyledCell {
  value: string | number | boolean | null;
  style?: XlsxCellStyle;
  /** External hyperlink target (https://...). */
  link?: string;
}

export type XlsxCell = string | number | boolean | null | XlsxFormulaCell | XlsxStyledCell;

export interface XlsxChart {
  type: "bar" | "line" | "pie";
  title?: string;
  seriesName?: string;
  categories: string[];
  values: number[];
  /** Top-left anchor such as "E2" (default). */
  position?: string;
}

export interface XlsxSheet {
  sheet?: string;
  rows: XlsxCell[][];
  column_widths?: number[];
  chart?: XlsxChart;
  /** Merged ranges such as ["A1:C1"] (Excel A1 notation). */
  merges?: string[];
  /** Freeze panes at this cell, e.g. "A2" or "B2". */
  freeze?: string;
}

export interface XlsxInput {
  sheet?: string;
  rows?: XlsxCell[][];
  column_widths?: number[];
  chart?: XlsxChart;
  sheets?: XlsxSheet[];
}

interface FontStyle {
  bold?: boolean;
  italic?: boolean;
  color?: string;
}

/** Collects the deduplicated fonts, fills, number formats and cell XFs used by a workbook. */
class StyleTable {
  readonly fonts: FontStyle[] = [{}];
  readonly fills: Array<string | null> = [null, null]; // 0 = none, 1 = gray125 (required)
  readonly numFmts = new Map<string, number>();
  readonly xfs: Array<{ fontId: number; fillId: number; numFmtId: number }> = [
    { fontId: 0, fillId: 0, numFmtId: 0 },
  ];
  private readonly xfIndex = new Map<string, number>([["0|0|0", 0]]);

  xf(style: XlsxCellStyle | undefined): number {
    const fontId = this.fontId(style);
    const fillId = this.fillId(style?.fill);
    const numFmtId = this.numFmtId(style?.format);
    const key = `${fontId}|${fillId}|${numFmtId}`;
    const existing = this.xfIndex.get(key);
    if (existing !== undefined) return existing;
    const id = this.xfs.length;
    this.xfs.push({ fontId, fillId, numFmtId });
    this.xfIndex.set(key, id);
    return id;
  }

  private fontId(style: XlsxCellStyle | undefined): number {
    const font: FontStyle = {
      ...(style?.bold ? { bold: true } : {}),
      ...(style?.italic ? { italic: true } : {}),
      ...(style?.color ? { color: normalizeColor(style.color) } : {}),
    };
    if (!font.bold && !font.italic && !font.color) return 0;
    const key = JSON.stringify(font);
    const index = this.fonts.findIndex((item) => JSON.stringify(item) === key);
    if (index !== -1) return index;
    this.fonts.push(font);
    return this.fonts.length - 1;
  }

  private fillId(fill: string | undefined): number {
    if (!fill) return 0;
    const color = normalizeColor(fill);
    const index = this.fills.indexOf(color);
    if (index !== -1) return index;
    this.fills.push(color);
    return this.fills.length - 1;
  }

  private numFmtId(format: XlsxCellFormat | undefined): number {
    if (!format) return 0;
    const code = numberFormatCode(format);
    if (!code) return 0;
    const existing = this.numFmts.get(code);
    if (existing !== undefined) return existing;
    const id = 164 + this.numFmts.size;
    this.numFmts.set(code, id);
    return id;
  }
}

function numberFormatCode(format: XlsxCellFormat): string | undefined {
  switch (format) {
    case "integer":
      return "0";
    case "decimal":
      return "0.00";
    case "currency":
      return '"$"#,##0.00';
    case "percent":
      return "0.00%";
    default:
      return format;
  }
}

function normalizeColor(color: string): string {
  const hex = color.replace(/^#/, "");
  if (!/^[0-9A-Fa-f]{6}$/.test(hex)) throw new Error(`invalid color: ${color}`);
  return hex.toUpperCase();
}

/** Build a workbook with one or more sheets, styles, widths and optional charts. */
export function buildXlsx(input: XlsxInput): Buffer {
  const sheets: XlsxSheet[] =
    input.sheets ?? [{ sheet: input.sheet, rows: input.rows ?? [], column_widths: input.column_widths, chart: input.chart }];
  if (sheets.length === 0) throw new Error("XLSX needs at least one sheet");
  if (sheets.length > MAX_SHEETS) throw new Error(`XLSX sheet limit is ${MAX_SHEETS}`);

  const names = new Set<string>();
  const normalized = sheets.map((sheet, index) => {
    let name = sanitizeSheetName(sheet.sheet, index);
    while (names.has(name.toLowerCase())) name = `${name.slice(0, 28)}_${index + 1}`;
    names.add(name.toLowerCase());
    validateRows(sheet.rows);
    return { ...sheet, name };
  });

  const styles = new StyleTable();
  const sheetXml = normalized.map((sheet) => buildSheet(sheet, styles));
  const charts = normalized.filter((sheet) => sheet.chart !== undefined).length;

  return createZip([
    { name: "[Content_Types].xml", data: contentTypes(normalized, charts) },
    { name: "_rels/.rels", data: packageRels() },
    { name: "xl/workbook.xml", data: workbook(normalized) },
    { name: "xl/_rels/workbook.xml.rels", data: workbookRels(normalized) },
    { name: "xl/styles.xml", data: stylesXml(styles) },
    ...normalized.map((sheet, index) => ({
      name: `xl/worksheets/sheet${index + 1}.xml`,
      data: sheetXml[index]!,
    })),
    ...sheetRelationships(normalized),
    ...drawingParts(normalized),
    ...chartParts(normalized),
  ]);
}

function validateRows(rows: XlsxCell[][]): void {
  if (rows.length === 0) throw new Error("XLSX needs at least one row");
  if (rows.length > MAX_ROWS) throw new Error(`XLSX row limit is ${MAX_ROWS}`);
  const columns = Math.max(...rows.map((row) => row.length));
  if (columns === 0) throw new Error("XLSX needs at least one column");
  if (columns > MAX_COLUMNS) throw new Error(`XLSX column limit is ${MAX_COLUMNS}`);
}

function buildSheet(sheet: XlsxSheet & { name: string }, styles: StyleTable): string {
  const rowsXml = sheet.rows
    .map((row, rowIndex) => {
      const cells = row
        .map((cell, columnIndex) => renderCell(cell, rowIndex, columnIndex, styles))
        .join("");
      return `<row r="${rowIndex + 1}">${cells}</row>`;
    })
    .join("");

  const widths = columnWidths(sheet.rows, sheet.column_widths);
  const cols =
    widths.length > 0
      ? `<cols>${widths
          .map(
            (width, index) =>
              `<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"/>`,
          )
          .join("")}</cols>`
      : "";
  const links = sheetLinks(sheet);
  const linkBase = sheet.chart ? 1 : 0;
  const hyperlinks =
    links.length > 0
      ? `<hyperlinks>${links
          .map((link, index) => `<hyperlink ref="${link.ref}" r:id="rId${linkBase + index + 1}"/>`)
          .join("")}</hyperlinks>`
      : "";
  const merges =
    sheet.merges && sheet.merges.length > 0
      ? `<mergeCells count="${sheet.merges.length}">${sheet.merges
          .map((range) => `<mergeCell ref="${range}"/>`)
          .join("")}</mergeCells>`
      : "";
  const drawing = sheet.chart ? '<drawing r:id="rId1"/>' : "";
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
    'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
    sheetViews(sheet.freeze) +
    cols +
    `<sheetData>${rowsXml}</sheetData>` +
    merges +
    hyperlinks +
    drawing +
    "</worksheet>"
  );
}

function sheetLinks(sheet: XlsxSheet): Array<{ ref: string; target: string }> {
  const links: Array<{ ref: string; target: string }> = [];
  sheet.rows.forEach((row, rowIndex) => {
    row.forEach((cell, columnIndex) => {
      if (typeof cell === "object" && cell !== null && "link" in cell && cell.link) {
        links.push({ ref: `${columnName(columnIndex + 1)}${rowIndex + 1}`, target: cell.link });
      }
    });
  });
  return links;
}

function sheetViews(freeze: string | undefined): string {
  if (!freeze) return "";
  const match = /^([A-Z]+)([0-9]+)$/.exec(freeze);
  if (!match) throw new Error(`Invalid freeze cell: ${freeze}`);
  const xSplit = columnNumber(match[1]!) - 1;
  const ySplit = Number(match[2]) - 1;
  const active = xSplit > 0 && ySplit > 0 ? "bottomRight" : ySplit > 0 ? "bottomLeft" : "topRight";
  const pane =
    `<pane${xSplit > 0 ? ` xSplit="${xSplit}"` : ""}${ySplit > 0 ? ` ySplit="${ySplit}"` : ""}` +
    ` topLeftCell="${freeze}" activePane="${active}" state="frozen"/>`;
  return `<sheetViews><sheetView workbookViewId="0">${pane}</sheetView></sheetViews>`;
}

function columnNumber(name: string): number {
  let value = 0;
  for (const char of name) value = value * 26 + (char.charCodeAt(0) - 64);
  return value;
}

function renderCell(
  cell: XlsxCell,
  rowIndex: number,
  columnIndex: number,
  styles: StyleTable,
): string {
  const ref = `${columnName(columnIndex + 1)}${rowIndex + 1}`;
  if (cell === null || cell === "") return "";
  if (typeof cell === "object") {
    if ("formula" in cell) {
      const formula = cell.formula.replace(/^=/, "");
      if (!formula.trim()) throw new Error("Empty formula");
      const cached =
        cell.value === undefined
          ? ""
          : typeof cell.value === "number"
            ? `<v>${cell.value}</v>`
            : `<v>${xmlEscape(cell.value)}</v>`;
      const type = typeof cell.value === "string" ? ' t="str"' : "";
      return `<c r="${ref}"${type}><f>${xmlEscape(formula)}</f>${cached}</c>`;
    }
    const styleId = styles.xf(cell.style);
    const style = styleId === 0 ? "" : ` s="${styleId}"`;
    const value = cell.value;
    if (value === null || value === "") return "";
    if (typeof value === "number") {
      if (!Number.isFinite(value)) throw new Error(`Invalid number at ${ref}`);
      return `<c r="${ref}"${style}><v>${value}</v></c>`;
    }
    if (typeof value === "boolean") {
      return `<c r="${ref}"${style} t="b"><v>${value ? 1 : 0}</v></c>`;
    }
    return `<c r="${ref}"${style} t="inlineStr"><is><t xml:space="preserve">${xmlEscape(value)}</t></is></c>`;
  }
  if (typeof cell === "number") {
    if (!Number.isFinite(cell)) throw new Error(`Invalid number at ${ref}`);
    return `<c r="${ref}"><v>${cell}</v></c>`;
  }
  if (typeof cell === "boolean") {
    return `<c r="${ref}" t="b"><v>${cell ? 1 : 0}</v></c>`;
  }
  return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xmlEscape(cell)}</t></is></c>`;
}

function columnWidths(rows: XlsxCell[][], explicit: number[] | undefined): number[] {
  const columns = Math.max(0, ...rows.map((row) => row.length));
  if (columns === 0) return [];
  const widths: number[] = [];
  for (let column = 0; column < columns; column += 1) {
    const configured = explicit?.[column];
    if (configured !== undefined) {
      if (!(configured > 0) || configured > 255) throw new Error(`invalid column width: ${configured}`);
      widths.push(Math.round(configured * 100) / 100);
      continue;
    }
    let longest = 0;
    for (const row of rows) longest = Math.max(longest, displayLength(row[column]));
    widths.push(Math.min(60, Math.max(8, longest + 2)));
  }
  return widths;
}

function displayLength(cell: XlsxCell | undefined): number {
  if (cell === undefined || cell === null) return 0;
  if (typeof cell === "object") {
    if ("formula" in cell) return cell.formula.length + 1;
    return cell.value === null ? 0 : String(cell.value).length;
  }
  return String(cell).length;
}

function contentTypes(sheets: Array<XlsxSheet & { name: string }>, charts: number): string {
  const chartOverrides = Array.from({ length: charts }, (_, index) =>
    `<Override PartName="/xl/charts/chart${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>` +
    `<Override PartName="/xl/drawings/drawing${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>`,
  ).join("");
  void sheets;
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
    sheetOverrides(sheets.length) +
    '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
    chartOverrides +
    "</Types>"
  );
}

function sheetOverrides(count: number): string {
  return Array.from(
    { length: count },
    (_, index) =>
      `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
  ).join("");
}

function packageRels(): string {
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
    "</Relationships>"
  );
}

function workbook(sheets: Array<XlsxSheet & { name: string }>): string {
  const entries = sheets
    .map(
      (sheet, index) =>
        `<sheet name="${xmlEscape(sheet.name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`,
    )
    .join("");
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
    'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
    `<sheets>${entries}</sheets></workbook>`
  );
}

function workbookRels(sheets: Array<XlsxSheet & { name: string }>): string {
  const entries = sheets
    .map(
      (_sheet, index) =>
        `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`,
    )
    .join("");
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    entries +
    `<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
    "</Relationships>"
  );
}

function stylesXml(styles: StyleTable): string {
  const fonts = styles.fonts
    .map((font) => {
      const props = [
        font.bold ? "<b/>" : "",
        font.italic ? "<i/>" : "",
        font.color ? `<color rgb="FF${font.color}"/>` : "",
        '<sz val="11"/>',
        '<name val="Calibri"/>',
      ].join("");
      return `<font>${props}</font>`;
    })
    .join("");
  const fills = styles.fills
    .map((fill, index) => {
      if (index === 0) return '<fill><patternFill patternType="none"/></fill>';
      if (index === 1) return '<fill><patternFill patternType="gray125"/></fill>';
      return `<fill><patternFill patternType="solid"><fgColor rgb="FF${fill}"/><bgColor indexed="64"/></patternFill></fill>`;
    })
    .join("");
  const numFmts =
    styles.numFmts.size === 0
      ? ""
      : `<numFmts count="${styles.numFmts.size}">${[...styles.numFmts.entries()]
          .map(([code, id]) => `<numFmt numFmtId="${id}" formatCode="${xmlEscape(code)}"/>`)
          .join("")}</numFmts>`;
  const xfs = styles.xfs
    .map(
      (xf) =>
        `<xf numFmtId="${xf.numFmtId}" fontId="${xf.fontId}" fillId="${xf.fillId}" borderId="0" xfId="0" applyFont="1" applyFill="1" applyNumberFormat="1"/>`,
    )
    .join("");
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    numFmts +
    `<fonts count="${styles.fonts.length}">${fonts}</fonts>` +
    `<fills count="${styles.fills.length}">${fills}</fills>` +
    '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    `<cellXfs count="${styles.xfs.length}">${xfs}</cellXfs>` +
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
    "</styleSheet>"
  );
}

function sheetRelationships(sheets: Array<XlsxSheet & { name: string }>): Array<{ name: string; data: string }> {
  const parts: Array<{ name: string; data: string }> = [];
  let drawing = 0;
  for (const [index, sheet] of sheets.entries()) {
    const links = sheetLinks(sheet);
    if (!sheet.chart && links.length === 0) continue;
    const relationships: string[] = [];
    if (sheet.chart) {
      drawing += 1;
      relationships.push(
        `<Relationship Id="rId${relationships.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing${drawing}.xml"/>`,
      );
    }
    for (const link of links) {
      relationships.push(
        `<Relationship Id="rId${relationships.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${xmlEscape(link.target)}" TargetMode="External"/>`,
      );
    }
    parts.push({
      name: `xl/worksheets/_rels/sheet${index + 1}.xml.rels`,
      data:
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        relationships.join("") +
        "</Relationships>",
    });
  }
  return parts;
}

function drawingParts(sheets: Array<XlsxSheet & { name: string }>): Array<{ name: string; data: string }> {
  const parts: Array<{ name: string; data: string }> = [];
  const charts = sheets.filter((sheet) => sheet.chart !== undefined);
  for (const [index] of charts.entries()) {
    const anchor = parseAnchor(charts[index]!.chart!.position ?? "E2");
    parts.push({
      name: `xl/drawings/drawing${index + 1}.xml`,
      data:
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" ' +
        'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">' +
        "<xdr:oneCellAnchor>" +
        `<xdr:from><xdr:col>${anchor.column}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${anchor.row}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>` +
        '<xdr:ext cx="5486400" cy="3200400"/>' +
        '<xdr:graphicFrame macro=""><xdr:nvGraphicFramePr>' +
        `<xdr:cNvPr id="${index + 2}" name="Chart ${index + 1}"/><xdr:cNvGraphicFramePr/>` +
        "</xdr:nvGraphicFramePr>" +
        '<xdr:xfrm><a:off x="0" y="0"/><a:ext cx="5486400" cy="3200400"/></xdr:xfrm>' +
        '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart">' +
        `<c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="rId1"/>` +
        "</a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:oneCellAnchor></xdr:wsDr>",
    });
    parts.push({
      name: `xl/drawings/_rels/drawing${index + 1}.xml.rels`,
      data:
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart${index + 1}.xml"/>` +
        "</Relationships>",
    });
  }
  return parts;
}

function chartParts(sheets: Array<XlsxSheet & { name: string }>): Array<{ name: string; data: string }> {
  return sheets
    .filter((sheet) => sheet.chart !== undefined)
    .map((sheet, index) => ({ name: `xl/charts/chart${index + 1}.xml`, data: chartXml(sheet.chart!) }));
}

function chartXml(chart: XlsxChart): string {
  if (chart.categories.length === 0 || chart.categories.length > MAX_CHART_POINTS) {
    throw new Error(`chart needs 1-${MAX_CHART_POINTS} categories`);
  }
  if (chart.categories.length !== chart.values.length) {
    throw new Error("chart categories and values must have the same length");
  }
  if (chart.values.some((value) => !Number.isFinite(value))) {
    throw new Error("chart values must be finite numbers");
  }
  const title = chart.title
    ? `<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>${xmlEscape(chart.title)}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title>`
    : "<c:autoTitleDeleted val=\"1\"/>";
  const seriesName = xmlEscape(chart.seriesName ?? "Series 1");
  const categories = chart.categories
    .map((name, index) => `<c:pt idx="${index}"><c:v>${xmlEscape(name)}</c:v></c:pt>`)
    .join("");
  const values = chart.values
    .map((value, index) => `<c:pt idx="${index}"><c:v>${value}</c:v></c:pt>`)
    .join("");
  const series =
    "<c:ser><c:idx val=\"0\"/><c:order val=\"0\"/>" +
    `<c:tx><c:strLit><c:ptCount val="1"/><c:pt idx="0"><c:v>${seriesName}</c:v></c:pt></c:strLit></c:tx>` +
    `<c:cat><c:strLit><c:ptCount val="${chart.categories.length}"/>${categories}</c:strLit></c:cat>` +
    `<c:val><c:numLit><c:formatCode>General</c:formatCode><c:ptCount val="${chart.values.length}"/>${values}</c:numLit></c:val>` +
    "</c:ser>";
  const plot =
    chart.type === "pie"
      ? `<c:pieChart><c:varyColors val="1"/>${series}</c:pieChart>`
      : chart.type === "line"
        ? `<c:lineChart><c:grouping val="standard"/>${series}<c:axId val="1"/><c:axId val="2"/></c:lineChart>`
        : `<c:barChart><c:barDir val="col"/><c:grouping val="clustered"/>${series}<c:axId val="1"/><c:axId val="2"/></c:barChart>`;
  const axes =
    chart.type === "pie"
      ? ""
      : '<c:catAx><c:axId val="1"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="b"/></c:catAx>' +
        '<c:valAx><c:axId val="2"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="l"/></c:valAx>';
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" ' +
    'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
    'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
    `<c:chart>${title}<c:plotArea><c:layout/>${plot}${axes}</c:plotArea><c:plotVisOnly val="1"/></c:chart>` +
    "</c:chartSpace>"
  );
}

function parseAnchor(position: string): { column: number; row: number } {
  const match = /^([A-Za-z]+)([0-9]+)$/.exec(position.trim());
  if (!match) throw new Error(`invalid chart position: ${position}`);
  let column = 0;
  for (const char of match[1]!.toUpperCase()) column = column * 26 + (char.charCodeAt(0) - 64);
  const row = Number(match[2]) - 1;
  if (column < 1 || row < 0) throw new Error(`invalid chart position: ${position}`);
  return { column: column - 1, row };
}

function sanitizeSheetName(name: string | undefined, index: number): string {
  const cleaned = (name ?? `Sheet${index + 1}`).replace(INVALID_SHEET_CHARS, "_").trim().slice(0, 31);
  return cleaned || `Sheet${index + 1}`;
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
