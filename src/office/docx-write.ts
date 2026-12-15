import { createZip } from "./zip-write.js";

export type DocxAlign = "left" | "center" | "right" | "justify";

export type DocxBlock =
  | { type: "paragraph"; text: string; align?: DocxAlign }
  | { type: "heading"; text: string; level?: 1 | 2 | 3 | 4 | 5 | 6; align?: DocxAlign }
  | { type: "bullet"; text: string; level?: number }
  | { type: "numbered"; text: string; number?: number }
  | { type: "table"; rows: string[][]; header?: boolean }
  | { type: "rule" }
  | { type: "page_break" };

export type DocxContent = string | DocxBlock[];

const MAX_BLOCKS = 5000;
const MAX_TABLE_ROWS = 1000;
const MAX_TABLE_COLUMNS = 50;

/** Convert plain text into paragraph blocks without dropping meaningful blank lines. */
export function textToBlocks(text: string): DocxBlock[] {
  if (!text.trim()) throw new Error("DOCX needs non-empty text");
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.trimEnd())
    .filter((line) => line.length > 0)
    .map((text) => ({ type: "paragraph" as const, text }));
}

/** Build a DOCX with structured blocks (or plain text for backwards compatibility). */
export function buildDocx(content: DocxContent): Buffer {
  const blocks = typeof content === "string" ? textToBlocks(content) : content;
  if (blocks.length === 0) throw new Error("DOCX needs at least one block");
  if (blocks.length > MAX_BLOCKS) throw new Error(`DOCX block limit is ${MAX_BLOCKS}`);

  const body = blocks.map((block, index) => renderBlock(block, index, blocks)).join("");
  return createZip([
    {
      name: "[Content_Types].xml",
      data:
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
        "</Types>",
    },
    {
      name: "_rels/.rels",
      data:
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
        "</Relationships>",
    },
    {
      name: "word/_rels/document.xml.rels",
      data:
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
        "</Relationships>",
    },
    {
      name: "word/styles.xml",
      data: buildStyles(),
    },
    {
      name: "word/document.xml",
      data:
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
        body +
        '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr>' +
        "</w:body></w:document>",
    },
  ]);
}

function renderBlock(block: DocxBlock, index: number, blocks: DocxBlock[]): string {
  switch (block.type) {
    case "paragraph":
      return paragraph(inlineRuns(block.text), { align: block.align });
    case "heading": {
      const level = Math.max(1, Math.min(6, block.level ?? 1));
      return paragraph(inlineRuns(block.text, { bold: true, size: headingSize(level) }), {
        style: `Heading${level}`,
        align: block.align,
      });
    }
    case "bullet": {
      const level = Math.max(0, Math.min(4, block.level ?? 0));
      const marker = ["• ", "  – ", "    · ", "      - ", "        · "][level] ?? "• ";
      return paragraph(run(marker) + inlineRuns(block.text), { indent: level * 360 });
    }
    case "numbered": {
      const number = block.number ?? autoNumber(blocks, index);
      return paragraph(run(`${number}. `) + inlineRuns(block.text), { indent: 0 });
    }
    case "table":
      return table(block);
    case "rule":
      return paragraph("", { rule: true });
    case "page_break":
      return '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
  }
}

function autoNumber(blocks: DocxBlock[], index: number): number {
  let count = 0;
  for (let i = 0; i <= index; i += 1) {
    const block = blocks[i]!;
    if (block.type === "numbered") count += 1;
    else count = 0;
  }
  return count;
}

function headingSize(level: number): number {
  return [32, 26, 24, 22, 22, 20][level - 1] ?? 22;
}

interface RunStyle {
  bold?: boolean;
  italic?: boolean;
  code?: boolean;
  size?: number;
}

function run(text: string, options: RunStyle = {}): string {
  const props: string[] = [];
  if (options.code) {
    props.push('<w:rFonts w:ascii="Courier New" w:hAnsi="Courier New" w:cs="Courier New"/>');
    props.push('<w:shd w:val="clear" w:color="auto" w:fill="F1F5F9"/>');
  }
  if (options.bold) props.push("<w:b/>");
  if (options.italic) props.push("<w:i/>");
  if (options.size) props.push(`<w:sz w:val="${options.size}"/><w:szCs w:val="${options.size}"/>`);
  const rPr = props.length > 0 ? `<w:rPr>${props.join("")}</w:rPr>` : "";
  return `<w:r>${rPr}<w:t xml:space="preserve">${xmlEscape(text)}</w:t></w:r>`;
}

/** Parse inline **bold**, *italic* / _italic_, and `code` markers into runs. */
function inlineRuns(text: string, base: RunStyle = {}): string {
  const pattern = /(\*\*[^*\n]+\*\*|__[^_\n]+__|`[^`\n]+`|\*[^*\n]+\*|_[^_\n]+_)/g;
  const parts: Array<{ text: string; style: RunStyle }> = [];
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    const index = match.index ?? 0;
    if (index > last) parts.push({ text: text.slice(last, index), style: base });
    const token = match[0];
    if (token.startsWith("**")) {
      parts.push({ text: token.slice(2, -2), style: { ...base, bold: true } });
    } else if (token.startsWith("__")) {
      parts.push({ text: token.slice(2, -2), style: { ...base, bold: true } });
    } else if (token.startsWith("`")) {
      parts.push({ text: token.slice(1, -1), style: { ...base, code: true } });
    } else if (token.startsWith("*")) {
      parts.push({ text: token.slice(1, -1), style: { ...base, italic: true } });
    } else {
      parts.push({ text: token.slice(1, -1), style: { ...base, italic: true } });
    }
    last = index + token.length;
  }
  if (last < text.length) parts.push({ text: text.slice(last), style: base });
  return parts.map((part) => run(part.text, part.style)).join("");
}

function paragraph(
  content: string,
  options: { style?: string; indent?: number; rule?: boolean; align?: DocxAlign } = {},
): string {
  const props: string[] = [];
  if (options.style) props.push(`<w:pStyle w:val="${options.style}"/>`);
  if (options.align) props.push(`<w:jc w:val="${options.align}"/>`);
  if (options.indent) props.push(`<w:ind w:left="${options.indent}"/>`);
  if (options.rule) {
    props.push('<w:pBdr><w:bottom w:val="single" w:sz="4" w:space="1" w:color="CBD5E1"/></w:pBdr>');
  }
  const pPr = props.length > 0 ? `<w:pPr>${props.join("")}</w:pPr>` : "";
  return `<w:p>${pPr}${content}</w:p>`;
}

function table(block: Extract<DocxBlock, { type: "table" }>): string {
  const rows = block.rows;
  if (rows.length === 0 || rows.length > MAX_TABLE_ROWS) {
    throw new Error(`DOCX table row count must be 1-${MAX_TABLE_ROWS}`);
  }
  const columns = Math.max(...rows.map((row) => row.length));
  if (columns === 0 || columns > MAX_TABLE_COLUMNS) {
    throw new Error(`DOCX table column count must be 1-${MAX_TABLE_COLUMNS}`);
  }
  const width = Math.max(500, Math.floor(9000 / columns));
  const rowsXml = rows
    .map((row, rowIndex) => {
      const cells = Array.from({ length: columns }, (_, columnIndex) => {
        const value = row[columnIndex] ?? "";
        const bold = block.header === true && rowIndex === 0;
        const cellText = paragraph(inlineRuns(String(value), { bold }));
        return (
          `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/></w:tcPr>${cellText}</w:tc>`
        );
      }).join("");
      return `<w:tr>${cells}</w:tr>`;
    })
    .join("");
  return (
    "<w:tbl><w:tblPr><w:tblW w:w=\"0\" w:type=\"auto\"/>" +
    '<w:tblBorders>' +
    '<w:top w:val="single" w:sz="4" w:space="0" w:color="94A3B8"/>' +
    '<w:left w:val="single" w:sz="4" w:space="0" w:color="94A3B8"/>' +
    '<w:bottom w:val="single" w:sz="4" w:space="0" w:color="94A3B8"/>' +
    '<w:right w:val="single" w:sz="4" w:space="0" w:color="94A3B8"/>' +
    '<w:insideH w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>' +
    '<w:insideV w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>' +
    "</w:tblBorders></w:tblPr>" +
    `${rowsXml}</w:tbl>`
  );
}

function buildStyles(): string {
  const headingStyles = [1, 2, 3, 4, 5, 6]
    .map(
      (level) =>
        `<w:style w:type="paragraph" w:styleId="Heading${level}">` +
        `<w:name w:val="heading ${level}"/><w:basedOn w:val="Normal"/>` +
        `<w:rPr><w:b/><w:sz w:val="${headingSize(level)}"/></w:rPr>` +
        '<w:pPr><w:spacing w:before="240" w:after="120"/></w:pPr>' +
        "</w:style>",
    )
    .join("");
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
    '<w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults>' +
    '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>' +
    headingStyles +
    "</w:styles>"
  );
}

function xmlEscape(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}
