import { OfficeError, readZipEntries } from "./zip.js";
import { decodeXmlEntities } from "./xml.js";

export function extractDocxText(data: Buffer): string {
  const entries = readZipEntries(data);
  const document = entries.get("word/document.xml");
  if (!document) throw new OfficeError("DOCX is missing word/document.xml");

  const xml = document.toString("utf8");
  const text = xml
    .replace(/<w:tab\b[^>]*\/>/g, "\t")
    .replace(/<w:br\b[^>]*\/>/g, "\n")
    .replace(/<\/w:p>/g, "\n")
    .replace(/<[^>]+>/g, "");

  return decodeXmlEntities(text)
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
