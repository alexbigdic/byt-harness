import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { buildPptx } from "../office/pptx-write.js";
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
