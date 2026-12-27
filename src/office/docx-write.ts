import { imageInfo } from "./image-size.js";
import { createZip } from "./zip-write.js";

export type DocxAlign = "left" | "center" | "right" | "justify";

export interface DocxImageBlock {
  type: "image";
  data: Buffer;
  mime?: "image/png" | "image/jpeg" | "image/gif";
  widthInches?: number;
  heightInches?: number;
  alt?: string;
  align?: "left" | "center" | "right";
}

export interface DocxPageOptions {
  /** Uniform page margin in inches (default 1). */
  marginInches?: number;
  /** Swap the page dimensions for landscape output. */
  orientation?: "portrait" | "landscape";
  /** Page size in inches (default US Letter). */
  widthInches?: number;
  heightInches?: number;
  /** Text shown in the page header. */
  header?: string;
  /** Text shown in the page footer. */
  footer?: string;
  /** Add a PAGE field to the footer. */
  pageNumbers?: boolean;
  /** Insert a title page before the content. */
  cover?: DocxCover;
}

export interface DocxCover {
  title: string;
  subtitle?: string;
  author?: string;
  date?: string;
}

export interface DocxThemeOptions {
  /** Default font family for the document. */
  fontFamily?: string;
  /** Default font size in points (default 11). */
  baseSizePt?: number;
  /** RRGGBB accent color used for headings. */
  accentColor?: string;
}

/** Optional per-block typography overrides. Sizes are points; spacing uses points. */
export interface DocxTextFormatting {
  /** RRGGBB text color. */
  color?: string;
  /** Font family for this block (validated like theme fonts). */
  fontFamily?: string;
  /** Font size in points (6-48). */
  sizePt?: number;
  /** Space before the paragraph in points (0-144). */
  spacingBeforePt?: number;
  /** Space after the paragraph in points (0-144). */
  spacingAfterPt?: number;
  /** Multiple line spacing, e.g. 1.5 (0.5-4). */
  lineSpacing?: number;
}

export type DocxBlock =
  | ({ type: "paragraph"; text: string; align?: DocxAlign } & DocxTextFormatting)
  | ({ type: "heading"; text: string; level?: 1 | 2 | 3 | 4 | 5 | 6; align?: DocxAlign } & DocxTextFormatting)
  | ({ type: "bullet"; text: string; level?: number } & DocxTextFormatting)
  | ({ type: "numbered"; text: string; number?: number } & DocxTextFormatting)
  | { type: "table"; rows: string[][]; header?: boolean }
  | { type: "rule" }
  | { type: "page_break" }
  | DocxImageBlock;

export type DocxContent = string | DocxBlock[];

const MAX_BLOCKS = 5000;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const EMU_PER_INCH = 914400;
const REL_HYPERLINK =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink";
const REL_IMAGE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image";

interface DocxContext {
  relationships: Array<{ id: string; type: string; target: string; mode?: string }>;
  media: Array<{ name: string; data: Buffer; mime: string }>;
  nextRel: number;
  nextDocPr: number;
}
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
export function buildDocx(
  content: DocxContent,
  page: DocxPageOptions = {},
  theme: DocxThemeOptions = {},
): Buffer {
  const provided = typeof content === "string" ? textToBlocks(content) : content;
  const blocks = [...(page.cover ? coverBlocks(page.cover) : []), ...provided];
  if (blocks.length === 0) throw new Error("DOCX needs at least one block");
  if (blocks.length > MAX_BLOCKS) throw new Error(`DOCX block limit is ${MAX_BLOCKS}`);
  const margin = page.marginInches ?? 1;
  if (!(margin >= 0) || margin > 3) throw new Error("margin must be between 0 and 3 inches");
  const width = page.widthInches ?? 8.5;
  const height = page.heightInches ?? 11;
  if (!(width >= 3) || !(height >= 3) || width > 30 || height > 30) {
    throw new Error("page size must be between 3 and 30 inches");
  }
  const fontFamily = theme.fontFamily?.trim();
  if (fontFamily && !/^[A-Za-z0-9 _.-]{1,64}$/.test(fontFamily)) {
    throw new Error("invalid font family");
  }
  const baseSizePt = theme.baseSizePt ?? 11;
  if (!(baseSizePt >= 6) || baseSizePt > 48) {
    throw new Error("font size must be between 6 and 48 points");
  }
  const accentColor = theme.accentColor?.replace(/^#/, "");
  if (accentColor !== undefined && !/^[0-9A-Fa-f]{6}$/.test(accentColor)) {
    throw new Error("accent color must be RRGGBB");
  }
  const headerText = page.header?.trim() ?? "";
  const footerText = page.footer?.trim() ?? "";
  if (headerText.length > 500 || footerText.length > 500) {
    throw new Error("header and footer are limited to 500 characters");
  }
  const wantsFooter = footerText !== "" || page.pageNumbers === true;
  const landscape = page.orientation === "landscape";
  const pageWidth = Math.round((landscape ? height : width) * 1440);
  const pageHeight = Math.round((landscape ? width : height) * 1440);
  const marginTwips = Math.round(margin * 1440);
  const headerRef =
    headerText === "" ? "" : '<w:headerReference w:type="default" r:id="rIdHeader"/>';
  const footerRef =
    wantsFooter ? '<w:footerReference w:type="default" r:id="rIdFooter"/>' : "";
  const section =
    `<w:sectPr>${headerRef}${footerRef}` +
    `<w:pgSz w:w="${pageWidth}" w:h="${pageHeight}"${landscape ? ' w:orient="landscape"' : ""}/>` +
    `<w:pgMar w:top="${marginTwips}" w:right="${marginTwips}" w:bottom="${marginTwips}" ` +
    `w:left="${marginTwips}" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>`;

  // rId1 is the styles relationship; links and images are added after it.
  const ctx: DocxContext = { relationships: [], media: [], nextRel: 2, nextDocPr: 1 };
  const body = blocks.map((block, index) => renderBlock(block, index, blocks, ctx)).join("");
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
        (headerText === ""
          ? ""
          : '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>') +
        (wantsFooter
          ? '<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>'
          : "") +
        imageContentTypes(ctx) +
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
        ctx.relationships
          .map(
            (rel) =>
              `<Relationship Id="${rel.id}" Type="${rel.type}" Target="${xmlEscape(rel.target)}"${rel.mode ? ` TargetMode="${rel.mode}"` : ""}/>`,
          )
          .join("") +
        (headerText === ""
          ? ""
          : '<Relationship Id="rIdHeader" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>') +
        (wantsFooter
          ? '<Relationship Id="rIdFooter" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>'
          : "") +
        "</Relationships>",
    },
    {
      name: "word/styles.xml",
      data: buildStyles({ fontFamily, baseSizePt, accentColor }),
    },
    {
      name: "word/document.xml",
      data:
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"' +
        ' xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"' +
        ' xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"' +
        ' xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"' +
        ' xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>' +
        body +
        section +
        "</w:body></w:document>",
    },
    ...(headerText === "" ? [] : [{ name: "word/header1.xml", data: headerXml(headerText) }]),
    ...(wantsFooter ? [{ name: "word/footer1.xml", data: footerXml(footerText, page.pageNumbers === true) }] : []),
    ...ctx.media.map((item) => ({ name: `word/media/${item.name}`, data: item.data })),
  ]);
}

function renderBlock(
  block: DocxBlock,
  index: number,
  blocks: DocxBlock[],
  ctx: DocxContext,
): string {
  switch (block.type) {
    case "paragraph": {
      const format = blockFormatting(block);
      return paragraph(inlineRuns(block.text, format.run, ctx), {
        align: block.align,
        ...format.paragraph,
      });
    }
    case "heading": {
      const level = Math.max(1, Math.min(6, block.level ?? 1));
      const format = blockFormatting(block);
      return paragraph(inlineRuns(block.text, { bold: true, size: headingSize(level), ...format.run }, ctx), {
        style: `Heading${level}`,
        align: block.align,
        ...format.paragraph,
      });
    }
    case "bullet": {
      const level = Math.max(0, Math.min(4, block.level ?? 0));
      const marker = ["• ", "  – ", "    · ", "      - ", "        · "][level] ?? "• ";
      const format = blockFormatting(block);
      return paragraph(run(marker) + inlineRuns(block.text, format.run, ctx), {
        indent: level * 360,
        ...format.paragraph,
      });
    }
    case "numbered": {
      const number = block.number ?? autoNumber(blocks, index);
      const format = blockFormatting(block);
      return paragraph(run(`${number}. `) + inlineRuns(block.text, format.run, ctx), {
        indent: 0,
        ...format.paragraph,
      });
    }
    case "table":
      return table(block, ctx);
    case "image":
      return image(block, ctx);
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
  color?: string;
  fontFamily?: string;
  size?: number;
}

interface ParagraphOptions {
  style?: string;
  indent?: number;
  rule?: boolean;
  align?: DocxAlign;
  spacingBefore?: number;
  spacingAfter?: number;
  lineSpacing?: number;
}

function blockFormatting(block: DocxTextFormatting): {
  run: RunStyle;
  paragraph: ParagraphOptions;
} {
  const run: RunStyle = {};
  const paragraph: ParagraphOptions = {};
  if (block.color !== undefined) {
    const color = block.color.replace(/^#/, "");
    if (!/^[0-9A-Fa-f]{6}$/.test(color)) throw new Error("text color must be RRGGBB");
    run.color = color;
  }
  if (block.fontFamily !== undefined) {
    const font = block.fontFamily.trim();
    if (!font || !/^[A-Za-z0-9 _.-]{1,64}$/.test(font)) throw new Error("invalid font family");
    run.fontFamily = font;
  }
  if (block.sizePt !== undefined) {
    if (!(block.sizePt >= 6) || block.sizePt > 48) {
      throw new Error("font size must be between 6 and 48 points");
    }
    run.size = Math.round(block.sizePt * 2);
  }
  if (block.spacingBeforePt !== undefined) {
    if (!(block.spacingBeforePt >= 0) || block.spacingBeforePt > 144) {
      throw new Error("spacing before must be between 0 and 144 points");
    }
    paragraph.spacingBefore = Math.round(block.spacingBeforePt * 20);
  }
  if (block.spacingAfterPt !== undefined) {
    if (!(block.spacingAfterPt >= 0) || block.spacingAfterPt > 144) {
      throw new Error("spacing after must be between 0 and 144 points");
    }
    paragraph.spacingAfter = Math.round(block.spacingAfterPt * 20);
  }
  if (block.lineSpacing !== undefined) {
    if (!(block.lineSpacing >= 0.5) || block.lineSpacing > 4) {
      throw new Error("line spacing must be between 0.5 and 4");
    }
    paragraph.lineSpacing = Math.round(block.lineSpacing * 240);
  }
  return { run, paragraph };
}

function run(text: string, options: RunStyle = {}): string {
  const props: string[] = [];
  if (options.code) {
    props.push('<w:rFonts w:ascii="Courier New" w:hAnsi="Courier New" w:cs="Courier New"/>');
  } else if (options.fontFamily) {
    const font = xmlEscape(options.fontFamily);
    props.push(`<w:rFonts w:ascii="${font}" w:hAnsi="${font}" w:cs="${font}"/>`);
  }
  if (options.bold) props.push("<w:b/>");
  if (options.italic) props.push("<w:i/>");
  if (options.color) props.push(`<w:color w:val="${options.color}"/>`);
  if (options.size) props.push(`<w:sz w:val="${options.size}"/><w:szCs w:val="${options.size}"/>`);
  if (options.code) props.push('<w:shd w:val="clear" w:color="auto" w:fill="F1F5F9"/>');
  const rPr = props.length > 0 ? `<w:rPr>${props.join("")}</w:rPr>` : "";
  return `<w:r>${rPr}<w:t xml:space="preserve">${xmlEscape(text)}</w:t></w:r>`;
}

/**
 * Parse inline **bold**, *italic* / _italic_, `code` and [label](https://…)
 * markers into runs. Links become real Word hyperlinks when a context is given.
 */
function inlineRuns(text: string, base: RunStyle = {}, ctx?: DocxContext): string {
  const pattern =
    /(\[([^\]\n]+)\]\(([^)\s]+)\)|\*\*[^*\n]+\*\*|__[^_\n]+__|`[^`\n]+`|\*[^*\n]+\*|_[^_\n]+_)/g;
  const parts: string[] = [];
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    const index = match.index ?? 0;
    if (index > last) parts.push(run(text.slice(last, index), base));
    const token = match[0];
    const label = match[2];
    const url = match[3];
    if (label !== undefined && url !== undefined) {
      if (ctx && /^https?:\/\//.test(url)) {
        const relId = addRelationship(ctx, REL_HYPERLINK, url, "External");
        parts.push(
          `<w:hyperlink r:id="${relId}"><w:r><w:rPr><w:rStyle w:val="Hyperlink"/></w:rPr>` +
            `<w:t xml:space="preserve">${xmlEscape(label)}</w:t></w:r></w:hyperlink>`,
        );
      } else {
        parts.push(run(`${label} (${url})`, base));
      }
    } else if (token.startsWith("**")) {
      parts.push(run(token.slice(2, -2), { ...base, bold: true }));
    } else if (token.startsWith("__")) {
      parts.push(run(token.slice(2, -2), { ...base, bold: true }));
    } else if (token.startsWith("`")) {
      parts.push(run(token.slice(1, -1), { ...base, code: true }));
    } else if (token.startsWith("*")) {
      parts.push(run(token.slice(1, -1), { ...base, italic: true }));
    } else {
      parts.push(run(token.slice(1, -1), { ...base, italic: true }));
    }
    last = index + token.length;
  }
  if (last < text.length) parts.push(run(text.slice(last), base));
  return parts.join("");
}

function paragraph(
  content: string,
  options: ParagraphOptions = {},
): string {
  const props: string[] = [];
  if (options.style) props.push(`<w:pStyle w:val="${options.style}"/>`);
  if (options.align) props.push(`<w:jc w:val="${options.align}"/>`);
  if (options.indent) props.push(`<w:ind w:left="${options.indent}"/>`);
  if (
    options.spacingBefore !== undefined ||
    options.spacingAfter !== undefined ||
    options.lineSpacing !== undefined
  ) {
    const attrs: string[] = [];
    if (options.spacingBefore !== undefined) attrs.push(`w:before="${options.spacingBefore}"`);
    if (options.spacingAfter !== undefined) attrs.push(`w:after="${options.spacingAfter}"`);
    if (options.lineSpacing !== undefined) attrs.push(`w:line="${options.lineSpacing}" w:lineRule="auto"`);
    props.push(`<w:spacing ${attrs.join(" ")}/>`);
  }
  if (options.rule) {
    props.push('<w:pBdr><w:bottom w:val="single" w:sz="4" w:space="1" w:color="CBD5E1"/></w:pBdr>');
  }
  const pPr = props.length > 0 ? `<w:pPr>${props.join("")}</w:pPr>` : "";
  return `<w:p>${pPr}${content}</w:p>`;
}

function table(block: Extract<DocxBlock, { type: "table" }>, ctx: DocxContext): string {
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
        const cellText = paragraph(inlineRuns(String(value), { bold }, ctx));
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

function coverBlocks(cover: DocxCover): DocxBlock[] {
  const blocks: DocxBlock[] = [
    { type: "paragraph", text: "", align: "center" },
    { type: "paragraph", text: "", align: "center" },
    { type: "heading", text: cover.title, level: 1, align: "center" },
  ];
  if (cover.subtitle) blocks.push({ type: "paragraph", text: cover.subtitle, align: "center" });
  if (cover.author) blocks.push({ type: "paragraph", text: cover.author, align: "center" });
  if (cover.date) blocks.push({ type: "paragraph", text: cover.date, align: "center" });
  blocks.push({ type: "page_break" });
  return blocks;
}

function headerXml(text: string): string {
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
    '<w:p><w:pPr><w:jc w:val="right"/></w:pPr>' +
    '<w:r><w:rPr><w:sz w:val="18"/><w:color w:val="64748B"/></w:rPr>' +
    `<w:t xml:space="preserve">${xmlEscape(text)}</w:t></w:r></w:p>` +
    "</w:hdr>"
  );
}

function footerXml(text: string, pageNumbers: boolean): string {
  const parts: string[] = [];
  if (text) {
    parts.push(
      '<w:r><w:rPr><w:sz w:val="18"/><w:color w:val="64748B"/></w:rPr>' +
        `<w:t xml:space="preserve">${xmlEscape(text)}</w:t></w:r>`,
    );
  }
  if (text && pageNumbers) {
    parts.push('<w:r><w:t xml:space="preserve"> · </w:t></w:r>');
  }
  if (pageNumbers) {
    parts.push(
      '<w:r><w:fldChar w:fldCharType="begin"/></w:r>',
      '<w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>',
      '<w:r><w:fldChar w:fldCharType="separate"/></w:r>',
      '<w:r><w:t>1</w:t></w:r>',
      '<w:r><w:fldChar w:fldCharType="end"/></w:r>',
    );
  }
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
    `<w:p><w:pPr><w:jc w:val="center"/></w:pPr>${parts.join("")}</w:p>` +
    "</w:ftr>"
  );
}

function buildStyles(
  theme: { fontFamily?: string; baseSizePt?: number; accentColor?: string } = {},
): string {
  const baseSize = Math.round((theme.baseSizePt ?? 11) * 2);
  const fonts = theme.fontFamily
    ? `<w:rFonts w:ascii="${xmlEscape(theme.fontFamily)}" w:hAnsi="${xmlEscape(theme.fontFamily)}" w:cs="${xmlEscape(theme.fontFamily)}"/>`
    : "";
  const headingColor = theme.accentColor ? `<w:color w:val="${theme.accentColor}"/>` : "";
  const headingStyles = [1, 2, 3, 4, 5, 6]
    .map(
      (level) =>
        `<w:style w:type="paragraph" w:styleId="Heading${level}">` +
        `<w:name w:val="heading ${level}"/><w:basedOn w:val="Normal"/>` +
        `<w:rPr><w:b/>${headingColor}<w:sz w:val="${headingSize(level)}"/></w:rPr>` +
        '<w:pPr><w:spacing w:before="240" w:after="120"/></w:pPr>' +
        "</w:style>",
    )
    .join("");
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
    `<w:docDefaults><w:rPrDefault><w:rPr>${fonts}<w:sz w:val="${baseSize}"/><w:szCs w:val="${baseSize}"/></w:rPr></w:rPrDefault></w:docDefaults>` +
    `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:rPr>${fonts}<w:sz w:val="${baseSize}"/><w:szCs w:val="${baseSize}"/></w:rPr></w:style>` +
    '<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/>' +
    '<w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr></w:style>' +
    headingStyles +
    "</w:styles>"
  );
}

function addRelationship(
  ctx: DocxContext,
  type: string,
  target: string,
  mode?: string,
): string {
  const id = `rId${ctx.nextRel}`;
  ctx.nextRel += 1;
  ctx.relationships.push({ id, type, target, ...(mode ? { mode } : {}) });
  return id;
}

function imageContentTypes(ctx: DocxContext): string {
  const seen = new Map<string, string>();
  for (const item of ctx.media) {
    const extension = item.name.split(".").pop() ?? "png";
    seen.set(extension, item.mime);
  }
  return [...seen.entries()]
    .map(([extension, mime]) => `<Default Extension="${extension}" ContentType="${mime}"/>`)
    .join("");
}

function image(block: DocxImageBlock, ctx: DocxContext): string {
  if (block.data.length === 0) throw new Error("image data is empty");
  if (block.data.length > MAX_IMAGE_BYTES) {
    throw new Error(`image is too large (${block.data.length} bytes; max ${MAX_IMAGE_BYTES})`);
  }
  const info = imageInfo(block.data);
  const widthInches = block.widthInches ?? 5;
  const heightInches = block.heightInches ?? (widthInches * info.height) / info.width;
  if (!(widthInches > 0) || !(heightInches > 0)) throw new Error("invalid image size");
  if (widthInches > 9 || heightInches > 9) throw new Error("image must fit within a 9 inch page");

  const name = `image${ctx.media.length + 1}.${info.extension}`;
  ctx.media.push({ name, data: block.data, mime: info.mime });
  const relId = addRelationship(ctx, REL_IMAGE, `media/${name}`);
  const cx = Math.round(widthInches * EMU_PER_INCH);
  const cy = Math.round(heightInches * EMU_PER_INCH);
  const docPr = ctx.nextDocPr;
  ctx.nextDocPr += 1;
  const alt = xmlEscape(block.alt ?? name);
  const align =
    block.align && block.align !== "left" ? `<w:pPr><w:jc w:val="${block.align}"/></w:pPr>` : "";
  return (
    `<w:p>${align}<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">` +
    `<wp:extent cx="${cx}" cy="${cy}"/>` +
    `<wp:docPr id="${docPr}" name="Picture ${docPr}" descr="${alt}"/>` +
    '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
    "<pic:pic><pic:nvPicPr>" +
    `<pic:cNvPr id="${docPr}" name="${name}"/><pic:cNvPicPr/></pic:nvPicPr>` +
    `<pic:blipFill><a:blip r:embed="${relId}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
    `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>` +
    '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>' +
    "</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>"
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
