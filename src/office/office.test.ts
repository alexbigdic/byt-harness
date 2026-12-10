import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { deflateRawSync } from "node:zlib";
import { createTempWorkspace } from "../test-helpers.js";
import { readFileTool } from "../tools/fs.js";
import type { ToolContext } from "../tools/types.js";
import { Workspace } from "../workspace.js";
import { extractDocxText } from "./docx.js";
import { extractPptxText } from "./pptx.js";
import { extractXlsxText } from "./xlsx.js";
import { isOfficePath } from "./index.js";

function makeZip(files: Record<string, string>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const nameBuffer = Buffer.from(name);
    const raw = Buffer.from(content);
    const compressed = deflateRawSync(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(0, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuffer.length, 26);
    locals.push(local, nameBuffer, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBuffer.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuffer);
    offset += local.length + nameBuffer.length + compressed.length;
  }
  const centralBuffer = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(files).length, 8);
  eocd.writeUInt16LE(Object.keys(files).length, 10);
  eocd.writeUInt32LE(centralBuffer.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBuffer, eocd]);
}

const docx = makeZip({
  "word/document.xml":
    '<?xml version="1.0"?><w:document xmlns:w="x"><w:body>' +
    "<w:p><w:r><w:t>Hello</w:t></w:r><w:r><w:t xml:space=\"preserve\"> world</w:t></w:r></w:p>" +
    "<w:p><w:r><w:t>Line 2 &amp; more</w:t></w:r></w:p>" +
    "</w:body></w:document>",
});

test("extracts DOCX paragraph text", () => {
  assert.equal(extractDocxText(docx), "Hello world\nLine 2 & more");
});

test("extracts the first XLSX worksheet with shared strings", () => {
  const xlsx = makeZip({
    "xl/sharedStrings.xml":
      '<sst xmlns="x"><si><t>Name</t></si><si><t>Alice</t></si><si><t>Score</t></si></sst>',
    "xl/worksheets/sheet1.xml":
      '<worksheet><sheetData>' +
      '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>2</v></c></row>' +
      '<row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2"><v>42</v></c></row>' +
      '<row r="3"><c r="A3" t="inlineStr"><is><t>Bob</t></is></c><c r="B3" t="str"><v>ok</v></c></row>' +
      "</sheetData></worksheet>",
  });
  assert.equal(extractXlsxText(xlsx), "Name\tScore\nAlice\t42\nBob\tok");
});

test("extracts PPTX slide text in slide order", () => {
  const pptx = makeZip({
    "ppt/slides/slide2.xml":
      '<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree><p:sp><p:txBody>' +
      "<a:p><a:r><a:t>Second slide</a:t></a:r></a:p>" +
      "</p:txBody></p:sp></p:spTree></p:cSld></p:sld>",
    "ppt/slides/slide1.xml":
      '<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree><p:sp><p:txBody>' +
      "<a:p><a:r><a:t>Quarterly review</a:t></a:r></a:p>" +
      "<a:p><a:r><a:t>Revenue up 12%</a:t></a:r></a:p>" +
      "</p:txBody></p:sp></p:spTree></p:cSld></p:sld>",
  });
  assert.equal(
    extractPptxText(pptx),
    "Slide 1: Quarterly review\nRevenue up 12%\n\nSlide 2: Second slide",
  );
  assert.equal(isOfficePath("deck.pptx"), true);
});

test("read_file extracts office documents instead of rejecting binary data", async () => {
  const temp = await createTempWorkspace();
  try {
    await writeFile(join(temp.root, "memo.docx"), docx);
    const ctx: ToolContext = {
      workspace: new Workspace(temp.root),
      signal: new AbortController().signal,
      todos: { items: [] },
    };
    const output = await readFileTool.execute({ path: "memo.docx" }, ctx);
    assert.match(output, /^# memo\.docx \(extracted text, lines 1-2 of 2\)/);
    assert.match(output, /Hello world\nLine 2 & more$/);
  } finally {
    await temp.cleanup();
  }
});
