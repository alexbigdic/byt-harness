import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { extractDocxText } from "../office/docx.js";
import { buildDocx, textToBlocks, type DocxBlock } from "../office/docx-write.js";
import { readZipEntries } from "../office/zip.js";
import { createTempWorkspace } from "../test-helpers.js";
import { Workspace } from "../workspace.js";
import { writeDocxTool } from "./docx.js";
import type { ToolContext } from "./types.js";

function context(root: string): ToolContext {
  return {
    workspace: new Workspace(root),
    signal: new AbortController().signal,
    todos: { items: [] },
  };
}

test("builds a DOCX from plain text that read_file can parse", () => {
  const data = buildDocx("Quarterly report\nRevenue: 42\n\nNext: hiring");
  assert.equal(extractDocxText(data), "Quarterly report\nRevenue: 42\nNext: hiring");
});

test("textToBlocks preserves non-empty lines and drops blank lines", () => {
  assert.deepEqual(textToBlocks("a\n\nb\n"), [
    { type: "paragraph", text: "a" },
    { type: "paragraph", text: "b" },
  ]);
  assert.throws(() => textToBlocks("   \n"), /non-empty/);
});

test("write_docx creates a readable document from plain content", async () => {
  const temp = await createTempWorkspace();
  try {
    await writeDocxTool.execute({ path: "memo.docx", content: "Hello\nWorld" }, context(temp.root));
    assert.equal(extractDocxText(await readFile(join(temp.root, "memo.docx"))), "Hello\nWorld");
  } finally {
    await temp.cleanup();
  }
});

test("write_docx renders structured headings, lists, tables and rules", async () => {
  const temp = await createTempWorkspace();
  try {
    const blocks: DocxBlock[] = [
      { type: "heading", text: "Quarterly Report", level: 1 },
      { type: "paragraph", text: "Summary line" },
      { type: "bullet", text: "First item" },
      { type: "bullet", text: "Nested item", level: 1 },
      { type: "numbered", text: "Step one" },
      { type: "numbered", text: "Step two" },
      { type: "table", rows: [["Name", "Value"], ["Revenue", "42"]], header: true },
      { type: "rule" },
    ];
    const data = buildDocx(blocks);
    const text = extractDocxText(data);
    assert.match(text, /Quarterly Report/);
    assert.match(text, /Summary line/);
    assert.match(text, /• First item/);
    assert.match(text, /– Nested item/);
    assert.match(text, /1\. Step one/);
    assert.match(text, /2\. Step two/);
    assert.match(text, /Name/);
    assert.match(text, /Revenue/);

    // The tool itself accepts the structured form and writes a parseable file.
    await writeDocxTool.execute({ path: "structured.docx", content: blocks }, context(temp.root));
    assert.match(extractDocxText(await readFile(join(temp.root, "structured.docx"))), /Quarterly Report/);
  } finally {
    await temp.cleanup();
  }
});

test("write_docx numbers consecutive numbered blocks automatically", () => {
  const data = buildDocx([
    { type: "numbered", text: "alpha" },
    { type: "numbered", text: "beta" },
    { type: "paragraph", text: "break" },
    { type: "numbered", text: "gamma" },
  ] as DocxBlock[]);
  const text = extractDocxText(data);
  assert.match(text, /1\. alpha/);
  assert.match(text, /2\. beta/);
  assert.match(text, /1\. gamma/);
});

test("write_docx rejects non-docx paths and oversized tables", async () => {
  const temp = await createTempWorkspace();
  try {
    await assert.rejects(
      () => writeDocxTool.execute({ path: "memo.txt", content: "x" }, context(temp.root)),
      /requires a \.docx path/,
    );
    assert.throws(
      () => buildDocx([{ type: "table", rows: [] }] as DocxBlock[]),
      /row count/,
    );
  } finally {
    await temp.cleanup();
  }
});

test("renders inline bold, italic and code runs", () => {
  const data = buildDocx([
    { type: "paragraph", text: "This is **bold**, *italic*, and `code`." },
    { type: "paragraph", text: "Unmatched * stays literal" },
  ]);
  const xml = readZipEntries(data).get("word/document.xml")!.toString("utf8");
  assert.match(xml, /<w:b\/>/);
  assert.match(xml, /<w:i\/>/);
  assert.match(xml, /Courier New/);
  assert.match(xml, /w:fill="F1F5F9"/);
  const text = extractDocxText(data);
  assert.match(text, /This is bold, italic, and code\./);
  assert.match(text, /Unmatched \* stays literal/);
});

test("extracts DOCX tables as tab-separated rows", () => {
  const data = buildDocx([
    { type: "paragraph", text: "Before" },
    {
      type: "table",
      rows: [
        ["Region", "Note"],
        ["North", "ok"],
      ],
    },
    { type: "paragraph", text: "After" },
  ]);
  assert.equal(extractDocxText(data), "Before\nRegion\tNote\nNorth\tok\nAfter");
});

test("write_docx recovers a JSON-stringified block array", async () => {
  const temp = await createTempWorkspace();
  try {
    const ctx: ToolContext = {
      workspace: new Workspace(temp.root),
      signal: new AbortController().signal,
      todos: { items: [] },
    };
    const blocks = JSON.stringify([
      { type: "heading", text: "Title", level: 1 },
      { type: "table", rows: [["A", "B"], ["1", "2"]], header: true },
    ]);
    await writeDocxTool.execute({ path: "report.docx", content: blocks }, ctx);
    const xml = readZipEntries(await readFile(join(temp.root, "report.docx")))
      .get("word/document.xml")!
      .toString("utf8");
    assert.match(xml, /<w:pStyle w:val="Heading1"\/>/);
    assert.match(xml, /<w:tbl>/);
    assert.doesNotMatch(xml, /\[&quot;type&quot;|\[\{"type"/);
  } finally {
    await temp.cleanup();
  }
});

test("write_docx keeps ordinary bracket text as plain text", async () => {
  const temp = await createTempWorkspace();
  try {
    const ctx: ToolContext = {
      workspace: new Workspace(temp.root),
      signal: new AbortController().signal,
      todos: { items: [] },
    };
    await writeDocxTool.execute({ path: "memo.docx", content: "[draft] intro" }, ctx);
    assert.equal(
      extractDocxText(await readFile(join(temp.root, "memo.docx"))),
      "[draft] intro",
    );
  } finally {
    await temp.cleanup();
  }
});

test("write_docx supports alignment and page breaks", async () => {
  const temp = await createTempWorkspace();
  try {
    const ctx: ToolContext = {
      workspace: new Workspace(temp.root),
      signal: new AbortController().signal,
      todos: { items: [] },
    };
    await writeDocxTool.execute(
      {
        path: "aligned.docx",
        content: [
          { type: "heading", text: "Centered", level: 1, align: "center" },
          { type: "paragraph", text: "Justified text.", align: "justify" },
          { type: "page_break" },
          { type: "paragraph", text: "Next page." },
        ],
      },
      ctx,
    );
    const xml = readZipEntries(await readFile(join(temp.root, "aligned.docx")))
      .get("word/document.xml")!
      .toString("utf8");
    assert.match(xml, /<w:pStyle w:val="Heading1"\/><w:jc w:val="center"\/>/);
    assert.match(xml, /<w:jc w:val="justify"\/>/);
    assert.match(xml, /<w:br w:type="page"\/>/);
  } finally {
    await temp.cleanup();
  }
});

test("write_docx turns markdown links into Word hyperlinks", async () => {
  const temp = await createTempWorkspace();
  try {
    const ctx: ToolContext = {
      workspace: new Workspace(temp.root),
      signal: new AbortController().signal,
      todos: { items: [] },
    };
    await writeDocxTool.execute(
      { path: "links.docx", content: [{ type: "paragraph", text: "See [docs](https://example.com/x) and [bad](javascript:1)." }] },
      ctx,
    );
    const entries = readZipEntries(await readFile(join(temp.root, "links.docx")));
    const xml = entries.get("word/document.xml")!.toString("utf8");
    const rels = entries.get("word/_rels/document.xml.rels")!.toString("utf8");
    assert.match(xml, /<w:hyperlink r:id="rId2">/);
    assert.match(xml, /<w:rStyle w:val="Hyperlink"\/>/);
    assert.match(rels, /Target="https:\/\/example.com\/x" TargetMode="External"/);
    assert.doesNotMatch(rels, /javascript:1/);
    assert.match(xml, /bad \(javascript:1\)/);
  } finally {
    await temp.cleanup();
  }
});

test("write_docx embeds images with a relationship and media part", async () => {
  const temp = await createTempWorkspace();
  try {
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PzWvWQAAAABJRU5ErkJggg==",
      "base64",
    );
    await writeFile(join(temp.root, "pixel.png"), png);
    const ctx: ToolContext = {
      workspace: new Workspace(temp.root),
      signal: new AbortController().signal,
      todos: { items: [] },
    };
    await writeDocxTool.execute(
      {
        path: "with-image.docx",
        content: [
          { type: "paragraph", text: "Before" },
          { type: "image", path: "pixel.png", width_inches: 2, alt: "a pixel" },
        ],
      },
      ctx,
    );
    const entries = readZipEntries(await readFile(join(temp.root, "with-image.docx")));
    assert.deepEqual([...entries.get("word/media/image1.png")!], [...png]);
    const rels = entries.get("word/_rels/document.xml.rels")!.toString("utf8");
    assert.match(rels, /Type="[^"]+\/image" Target="media\/image1.png"/);
    const xml = entries.get("word/document.xml")!.toString("utf8");
    assert.match(xml, /<wp:extent cx="1828800" cy="1828800"\/>/);
    assert.match(xml, /<a:blip r:embed="rId2"\/>/);
    assert.match(xml, /descr="a pixel"/);
    assert.match(
      entries.get("[Content_Types].xml")!.toString("utf8"),
      /<Default Extension="png" ContentType="image\/png"\/>/,
    );

    await assert.rejects(
      () => writeDocxTool.execute({ path: "x.docx", content: [{ type: "image", path: "../outside.png" }] }, ctx),
      /escapes workspace/,
    );
  } finally {
    await temp.cleanup();
  }
});

test("write_docx honors page setup and image alignment", async () => {
  const temp = await createTempWorkspace();
  try {
    await writeFile(
      join(temp.root, "dot.png"),
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PzWvWQAAAABJRU5ErkJggg==",
        "base64",
      ),
    );
    const ctx: ToolContext = {
      workspace: new Workspace(temp.root),
      signal: new AbortController().signal,
      todos: { items: [] },
    };
    await writeDocxTool.execute(
      {
        path: "setup.docx",
        page: { margin_inches: 0.5, orientation: "landscape" },
        content: [{ type: "image", path: "dot.png", width_inches: 1, align: "center" }],
      },
      ctx,
    );
    const xml = readZipEntries(await readFile(join(temp.root, "setup.docx")))
      .get("word/document.xml")!
      .toString("utf8");
    assert.match(xml, /<w:pgSz w:w="15840" w:h="12240" w:orient="landscape"\/>/);
    assert.match(xml, /<w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720"/);
    assert.match(xml, /<w:pPr><w:jc w:val="center"\/><\/w:pPr><w:r><w:drawing>/);
  } finally {
    await temp.cleanup();
  }
});

test("write_docx adds a theme, header, footer page numbers and a cover", async () => {
  const temp = await createTempWorkspace();
  try {
    const ctx: ToolContext = {
      workspace: new Workspace(temp.root),
      signal: new AbortController().signal,
      todos: { items: [] },
    };
    await writeDocxTool.execute(
      {
        path: "themed.docx",
        content: "Body text",
        page: {
          header: "Confidential",
          footer: "Acme Corp",
          page_numbers: true,
          cover: { title: "Q4 Report", subtitle: "Revenue", author: "byt" },
        },
        theme: { font_family: "Georgia", base_size_pt: 12, accent_color: "1F4E79" },
      },
      ctx,
    );
    const entries = readZipEntries(await readFile(join(temp.root, "themed.docx")));
    const document = entries.get("word/document.xml")!.toString("utf8");
    const styles = entries.get("word/styles.xml")!.toString("utf8");
    assert.match(document, /<w:headerReference w:type="default" r:id="rIdHeader"\/>/);
    assert.match(document, /<w:footerReference w:type="default" r:id="rIdFooter"\/>/);
    assert.match(entries.get("word/header1.xml")!.toString("utf8"), /Confidential/);
    const footer = entries.get("word/footer1.xml")!.toString("utf8");
    assert.match(footer, /Acme Corp/);
    assert.match(footer, /PAGE/);
    assert.match(styles, /w:ascii="Georgia"/);
    assert.match(styles, /<w:sz w:val="24"\/>/);
    assert.match(styles, /<w:color w:val="1F4E79"\/>/);
    assert.ok(document.indexOf("Q4 Report") < document.indexOf("Body text"), "cover comes first");
    assert.match(document, /<w:br w:type="page"\/>/);
  } finally {
    await temp.cleanup();
  }
});

test("write_docx applies block-level typography overrides", async () => {
  const temp = await createTempWorkspace();
  try {
    await writeDocxTool.execute(
      {
        path: "styled.docx",
        content: [
          {
            type: "paragraph",
            text: "Lead paragraph",
            color: "#1F4E79",
            font_family: "Georgia",
            size_pt: 13,
            spacing_before_pt: 6,
            spacing_after_pt: 12,
            line_spacing: 1.5,
          },
          { type: "heading", text: "Headline", level: 2, color: "AA0000", size_pt: 18 },
          { type: "bullet", text: "Colored bullet", color: "00AA00" },
        ],
      },
      context(temp.root),
    );
    const xml = readZipEntries(await readFile(join(temp.root, "styled.docx")))
      .get("word/document.xml")!
      .toString("utf8");
    assert.match(xml, /<w:rFonts w:ascii="Georgia" w:hAnsi="Georgia" w:cs="Georgia"\/>/);
    assert.match(xml, /<w:color w:val="1F4E79"\/>/);
    assert.match(xml, /<w:sz w:val="26"\/>/);
    assert.match(
      xml,
      /<w:spacing w:before="120" w:after="240" w:line="360" w:lineRule="auto"\/>/,
    );
    assert.match(xml, /<w:color w:val="AA0000"\/>/);
    assert.match(xml, /<w:sz w:val="36"\/>/);
    assert.match(xml, /<w:color w:val="00AA00"\/>/);
    assert.equal(
      extractDocxText(await readFile(join(temp.root, "styled.docx"))),
      "Lead paragraph\nHeadline\n• Colored bullet",
    );

    assert.throws(
      () => buildDocx([{ type: "paragraph", text: "x", color: "red" }]),
      /text color must be RRGGBB/,
    );
    assert.throws(
      () => buildDocx([{ type: "paragraph", text: "x", lineSpacing: 9 }]),
      /line spacing/,
    );
    assert.throws(
      () => buildDocx([{ type: "bullet", text: "x", fontFamily: "Arial\"><w:bad/>" }]),
      /invalid font family/,
    );
  } finally {
    await temp.cleanup();
  }
});
