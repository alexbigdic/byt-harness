import { OfficeError, readZipEntries } from "./zip.js";
import { decodeXmlEntities } from "./xml.js";

/** Extract the first worksheet as tab-separated text. */
export function extractXlsxText(data: Buffer): string {
  const entries = readZipEntries(data);
  const sharedStrings = parseSharedStrings(entries.get("xl/sharedStrings.xml"));
  const sheetNames = [...entries.keys()]
    .filter((name) => /^xl\/worksheets\/sheet\d+\.xml$/.test(name))
    .sort((a, b) => sheetNumber(a) - sheetNumber(b));
  const sheetName = sheetNames[0];
  if (!sheetName) throw new OfficeError("XLSX is missing worksheets");

  const sheet = entries.get(sheetName)!.toString("utf8");
  const rows: string[] = [];
  for (const rowMatch of sheet.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const cells: string[] = [];
    for (const cellMatch of rowMatch[1]!.matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)) {
      const attrs = cellMatch[1]!;
      const inner = cellMatch[2]!;
      const ref = /\br="([A-Z]+)\d+"/.exec(attrs)?.[1];
      const column = ref ? columnIndex(ref) : cells.length;
      cells[column] = cellValue(attrs, inner, sharedStrings);
    }
    while (cells.length > 0 && cells.at(-1) === "") cells.pop();
    if (cells.length > 0) rows.push(cells.join("\t"));
  }
  return rows.join("\n");
}

function parseSharedStrings(xml: Buffer | undefined): string[] {
  if (!xml) return [];
  const text = xml.toString("utf8");
  const values: string[] = [];
  for (const item of text.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) {
    const parts = [...item[1]!.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((match) =>
      decodeXmlEntities(match[1]!),
    );
    values.push(parts.join(""));
  }
  return values;
}

function cellValue(attrs: string, inner: string, sharedStrings: string[]): string {
  const type = /\bt="([^"]+)"/.exec(attrs)?.[1];
  if (type === "inlineStr") {
    return [...inner.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)]
      .map((match) => decodeXmlEntities(match[1]!))
      .join("");
  }
  const value = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(inner)?.[1];
  if (value === undefined) return "";
  if (type === "s") {
    const index = Number(value);
    return Number.isInteger(index) ? (sharedStrings[index] ?? "") : "";
  }
  return decodeXmlEntities(value);
}

function columnIndex(letters: string): number {
  let index = 0;
  for (const char of letters) index = index * 26 + (char.charCodeAt(0) - 64);
  return Math.max(0, index - 1);
}

function sheetNumber(path: string): number {
  return Number(/sheet(\d+)\.xml$/.exec(path)?.[1] ?? 0);
}
