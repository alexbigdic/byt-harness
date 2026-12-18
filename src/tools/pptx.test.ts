import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { buildPptx } from "../office/pptx-write.js";
import { extractPptxText } from "../office/pptx.js";
import { readZipEntries } from "../office/zip.js";
import { createTempWorkspace } from "../test-helpers.js";
import { Workspace } from "../workspace.js";
import { writePptxTool } from "./pptx.js";
import type { ToolContext } from "./types.js";

test("builds a readable multi-slide PPTX", async () => {
  const data = await buildPptx({
    slides: [
      { title: "Q4 Summary", bullets: ["Revenue: 42", "Next: hiring"] },
      { title: "Thanks" },
    ],
  });
  const entries = readZipEntries(data);
  const first = entries.get("ppt/slides/slide1.xml")?.toString("utf8") ?? "";
  const second = entries.get("ppt/slides/slide2.xml")?.toString("utf8") ?? "";
  assert.match(first, /Q4 Summary/);
  assert.match(first, /Revenue: 42/);
  assert.match(second, /Thanks/);
});

test("write_pptx creates a presentation", async () => {
  const temp = await createTempWorkspace();
  try {
    const ctx: ToolContext = {
      workspace: new Workspace(temp.root),
      signal: new AbortController().signal,
      todos: { items: [] },
    };
    const result = await writePptxTool.execute(
      { path: "deck.pptx", slides: [{ title: "Hello", bullets: ["World"] }] },
      ctx,
    );
    assert.match(result, /Wrote \d+ bytes to deck\.pptx/);
    const entries = readZipEntries(await readFile(join(temp.root, "deck.pptx")));
    assert.match(entries.get("ppt/slides/slide1.xml")?.toString("utf8") ?? "", /Hello/);
  } finally {
    await temp.cleanup();
  }
});

test("write_pptx rejects non-pptx paths", async () => {
  const temp = await createTempWorkspace();
  try {
    const ctx: ToolContext = {
      workspace: new Workspace(temp.root),
      signal: new AbortController().signal,
      todos: { items: [] },
    };
    await assert.rejects(
      () => writePptxTool.execute({ path: "deck.docx", slides: [{ title: "x" }] }, ctx),
      /requires a \.pptx path/,
    );
  } finally {
    await temp.cleanup();
  }
});

test("builds a rich PPTX with subtitle, nested bullets, table and notes", async () => {
  const data = await buildPptx({
    slides: [
      {
        title: "Rich Deck",
        subtitle: "Q4 report",
        bullets: [
          "Top level",
          { text: "Nested", level: 1 },
          { text: "Important", bold: true },
        ],
        table: { rows: [["Region", "Sales"], ["North", "42"]], header: true },
        notes: "Remember to mention hiring",
      },
    ],
  });
  const entries = readZipEntries(data);
  const slide = entries.get("ppt/slides/slide1.xml")?.toString("utf8") ?? "";
  assert.match(slide, /Rich Deck/);
  assert.match(slide, /Q4 report/);
  assert.match(slide, /Top level/);
  assert.match(slide, /Nested/);
  assert.match(slide, /Important/);
  assert.match(slide, /Region/);
  assert.match(slide, /Sales/);
  // Speaker notes live in a separate part.
  const noteParts = [...entries.keys()].filter((name) => /notesSlide\d+\.xml$/.test(name));
  assert.ok(noteParts.length >= 1, "expected a speaker notes part");
  const notesXml = entries.get(noteParts[0]!)!.toString("utf8");
  assert.match(notesXml, /Remember to mention hiring/);
  // Read tool still extracts the visible slide text.
  assert.match(extractPptxText(data), /Rich Deck/);
  assert.match(extractPptxText(data), /North/);
});

test("write_pptx rejects oversized tables", async () => {
  await assert.rejects(
    () => buildPptx({ slides: [{ title: "x", table: { rows: [] } }] }),
    /row count/,
  );
});

test("write_pptx accepts JSON-stringified slides", async () => {
  const temp = await createTempWorkspace();
  try {
    const ctx: ToolContext = {
      workspace: new Workspace(temp.root),
      signal: new AbortController().signal,
      todos: { items: [] },
    };
    await writePptxTool.execute(
      {
        path: "deck.pptx",
        slides: JSON.stringify([{ title: "Recovered", bullets: ["one", { text: "two", level: 1 }] }]),
      },
      ctx,
    );
    const text = extractPptxText(await readFile(join(temp.root, "deck.pptx")));
    assert.match(text, /Recovered/);
    assert.match(text, /one/);
    assert.match(text, /two/);
  } finally {
    await temp.cleanup();
  }
});

test("write_pptx embeds images and charts", async () => {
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
    await writePptxTool.execute(
      {
        path: "media.pptx",
        slides: [
          {
            title: "Numbers",
            chart: { type: "bar", title: "Revenue", categories: ["Q1", "Q2"], values: [10, 20] },
          },
          {
            title: "Picture",
            images: [{ path: "dot.png", w: 2, h: 2, alt: "a dot" }],
          },
        ],
      },
      ctx,
    );
    const entries = readZipEntries(await readFile(join(temp.root, "media.pptx")));
    assert.ok(entries.get("ppt/charts/chart1.xml"));
    assert.ok([...entries.keys()].some((name) => /^ppt\/media\/.*\.png$/.test(name)));
    const chart = entries.get("ppt/charts/chart1.xml")!.toString("utf8");
    assert.match(chart, /Revenue/);
    assert.match(chart, /<c:v>20<\/c:v>/);
    const slide2 = entries.get("ppt/slides/slide2.xml")!.toString("utf8");
    assert.match(slide2, /<p:pic>/);
    assert.match(slide2, /descr="a dot"/);
  } finally {
    await temp.cleanup();
  }
});

test("write_pptx links bullet text", async () => {
  const temp = await createTempWorkspace();
  try {
    const ctx: ToolContext = {
      workspace: new Workspace(temp.root),
      signal: new AbortController().signal,
      todos: { items: [] },
    };
    await writePptxTool.execute(
      {
        path: "links.pptx",
        slides: [
          {
            title: "Links",
            bullets: [
              { text: "docs", link: "https://example.com/docs" },
              "plain",
            ],
          },
        ],
      },
      ctx,
    );
    const entries = readZipEntries(await readFile(join(temp.root, "links.pptx")));
    const slide = entries.get("ppt/slides/slide1.xml")!.toString("utf8");
    assert.match(slide, /<a:hlinkClick r:id="rId\d+"/);
    const rels = entries.get("ppt/slides/_rels/slide1.xml.rels")!.toString("utf8");
    assert.match(rels, /Target="https:\/\/example\.com\/docs"/);
    assert.match(rels, /TargetMode="External"/);
  } finally {
    await temp.cleanup();
  }
});

test("write_pptx applies a theme", async () => {
  const temp = await createTempWorkspace();
  try {
    const ctx: ToolContext = {
      workspace: new Workspace(temp.root),
      signal: new AbortController().signal,
      todos: { items: [] },
    };
    await writePptxTool.execute(
      {
        path: "themed.pptx",
        theme: { heading_font: "Georgia", body_font: "Verdana", accent_color: "FF0000" },
        slides: [{ title: "Hi" }],
      },
      ctx,
    );
    const entries = readZipEntries(await readFile(join(temp.root, "themed.pptx")));
    const theme = entries.get("ppt/theme/theme1.xml")!.toString("utf8");
    assert.match(theme, /Georgia/);
    assert.match(theme, /Verdana/);
    assert.match(entries.get("ppt/slides/slide1.xml")!.toString("utf8"), /FF0000/);
  } finally {
    await temp.cleanup();
  }
});
