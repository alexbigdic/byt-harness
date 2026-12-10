import { OfficeError, readZipEntries } from "./zip.js";
import { decodeXmlEntities, stripXmlTags } from "./xml.js";

/** Extract visible text from ppt/slides/slideN.xml in slide order. */
export function extractPptxText(data: Buffer): string {
  const files = readZipEntries(data);
  const slides = [...files.keys()]
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name))
    .sort((a, b) => slideNumber(a) - slideNumber(b));
  if (slides.length === 0) throw new OfficeError("PPTX has no slides");
  const output = slides.map((name, index) => {
    const xml = files.get(name)!.toString("utf8");
    const withBreaks = xml.replace(/<\/a:p>/gi, "\n");
    const text = withBreaks
      .replace(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/gi, (_match, inner: string) => {
        return decodeXmlEntities(stripXmlTags(inner));
      })
      .replace(/<[^>]+>/g, "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .join("\n");
    return text ? `Slide ${index + 1}: ${text}` : "";
  });
  const result = output.filter(Boolean).join("\n\n");
  if (!result) throw new OfficeError("PPTX slides contain no text");
  return result;
}

function slideNumber(name: string): number {
  const match = /slide(\d+)\.xml$/.exec(name);
  return match ? Number(match[1]) : 0;
}
