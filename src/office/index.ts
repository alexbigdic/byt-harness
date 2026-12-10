import { extname } from "node:path";
import { extractDocxText } from "./docx.js";
import { extractXlsxText } from "./xlsx.js";

export { OfficeError } from "./zip.js";

export function isOfficePath(path: string): boolean {
  const extension = extname(path).toLowerCase();
  return extension === ".docx" || extension === ".xlsx";
}

export function extractOfficeText(path: string, data: Buffer): string {
  const extension = extname(path).toLowerCase();
  if (extension === ".docx") return extractDocxText(data);
  if (extension === ".xlsx") return extractXlsxText(data);
  throw new Error(`Unsupported office extension: ${extension}`);
}
