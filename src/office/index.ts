import { extname } from "node:path";
import { extractDocxText } from "./docx.js";
import { extractPptxText } from "./pptx.js";
import { extractXlsxText } from "./xlsx.js";

export { OfficeError } from "./zip.js";

export function isOfficePath(path: string): boolean {
  const extension = extname(path).toLowerCase();
  return extension === ".docx" || extension === ".xlsx" || extension === ".pptx";
}

export function extractOfficeText(
  path: string,
  data: Buffer,
  options: { sheet?: string | number } = {},
): string {
  const extension = extname(path).toLowerCase();
  if (extension === ".docx") return extractDocxText(data);
  if (extension === ".xlsx") return extractXlsxText(data, options);
  if (extension === ".pptx") return extractPptxText(data);
  throw new Error(`Unsupported office extension: ${extension}`);
}

export { listXlsxSheets } from "./xlsx.js";
export { extractPdfText, PdfExtractionError } from "./pdf.js";

export { buildPptx } from "./pptx-write.js";
