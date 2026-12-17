import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { readZipEntries } from "../office/zip.js";
import { extractXlsxText, listXlsxSheets } from "../office/xlsx.js";
import { buildXlsx } from "../office/xlsx-write.js";
import { createTempWorkspace } from "../test-helpers.js";
import { Workspace } from "../workspace.js";
import { writeXlsxTool } from "./office.js";
import { readFileTool } from "./fs.js";
import type { ToolContext } from "./types.js";

function readAllEntries(data: Buffer): Map<string, string> {
  const entries = readZipEntries(data);
  return new Map([...entries].map(([name, value]) => [name, value.toString("utf8")]));
}

test("builds an XLSX that read_file can parse", () => {
  const data = buildXlsx({
    sheet: "Scores",
    rows: [
      ["Name", "Score"],
      ["Alice", 42],
      ["Bob", 58],
      ["A & B", null],
    ],
  });
  assert.equal(extractXlsxText(data), "Name\tScore\nAlice\t42\nBob\t58\nA & B");
});

test("write_xlsx creates a readable workbook", async () => {
  const temp = await createTempWorkspace();
  try {
    const ctx: ToolContext = {
      workspace: new Workspace(temp.root),
      signal: new AbortController().signal,
      todos: { items: [] },
    };
    const result = await writeXlsxTool.execute(
      { path: "report.xlsx", sheet: "Q4", rows: [["Item", "Total"], ["A", 3], ["B", 7]] },
      ctx,
    );
    assert.match(result, /Wrote \d+ bytes to report\.xlsx/);
    const text = extractXlsxText(await readFile(join(temp.root, "report.xlsx")));
    assert.equal(text, "Item\tTotal\nA\t3\nB\t7");
  } finally {
    await temp.cleanup();
  }
});

test("write_xlsx rejects non-xlsx paths", async () => {
  const temp = await createTempWorkspace();
  try {
    const ctx: ToolContext = {
      workspace: new Workspace(temp.root),
      signal: new AbortController().signal,
      todos: { items: [] },
    };
    await assert.rejects(
      () => writeXlsxTool.execute({ path: "report.csv", rows: [["x"]] }, ctx),
      /requires a \.xlsx path/,
    );
  } finally {
    await temp.cleanup();
  }
});

test("buildXlsx creates multiple named worksheets", () => {
  const data = buildXlsx({
    sheets: [
      { sheet: "Q1", rows: [["Month", "Revenue"], ["Jan", 10]] },
      { sheet: "Q2", rows: [["Month", "Revenue"], ["Apr", 20]] },
    ],
  });
  const entries = readAllEntries(data);
  const workbook = entries.get("xl/workbook.xml")!;
  assert.match(workbook, /name="Q1"/);
  assert.match(workbook, /name="Q2"/);
  assert.ok(entries.has("xl/worksheets/sheet1.xml"));
  assert.ok(entries.has("xl/worksheets/sheet2.xml"));
  // extractXlsxText reads the first worksheet.
  assert.equal(extractXlsxText(data), "Month\tRevenue\nJan\t10");
});

test("write_xlsx tool accepts multiple sheets", async () => {
  const temp = await createTempWorkspace();
  try {
    const ctx: ToolContext = {
      workspace: new Workspace(temp.root),
      signal: new AbortController().signal,
      todos: { items: [] },
    };
    const result = await writeXlsxTool.execute(
      {
        path: "book.xlsx",
        sheets: [
          { sheet: "Summary", rows: [["Metric", "Value"], ["Total", 100]] },
          { sheet: "Details", rows: [["Item", "Qty"], ["Widget", 2]] },
        ],
      },
      ctx,
    );
    assert.match(result, /2 sheet\(s\), 4 rows/);
    const entries = readAllEntries(await readFile(join(temp.root, "book.xlsx")));
    assert.match(entries.get("xl/workbook.xml")!, /name="Summary"/);
    assert.match(entries.get("xl/workbook.xml")!, /name="Details"/);
  } finally {
    await temp.cleanup();
  }
});

test("buildXlsx sanitizes invalid sheet names and deduplicates", () => {
  const data = buildXlsx({
    sheets: [
      { sheet: "a/b", rows: [["A", 1]] },
      { sheet: "a?b", rows: [["B", 2]] },
    ],
  });
  const workbook = readAllEntries(data).get("xl/workbook.xml")!;
  assert.match(workbook, /name="a_b"/);
  assert.match(workbook, /name="a_b_2"/);
});

test("reads a selected XLSX worksheet by name and by index", async () => {
  const temp = await createTempWorkspace();
  try {
    const data = buildXlsx({
      sheets: [
        { sheet: "Q1", rows: [["Month", "Revenue"], ["Jan", 10]] },
        { sheet: "Q2", rows: [["Month", "Revenue"], ["Apr", 20]] },
      ],
    });
    const path = join(temp.root, "book.xlsx");
    await writeFile(path, data);
    const ctx: ToolContext = {
      workspace: new Workspace(temp.root),
      signal: new AbortController().signal,
      todos: { items: [] },
    };
    const byName = await readFileTool.execute({ path: "book.xlsx", sheet: "Q2" }, ctx);
    assert.match(byName, /Apr\t20/);
    assert.doesNotMatch(byName, /Jan/);
    const byIndex = await readFileTool.execute({ path: "book.xlsx", sheet: 1 }, ctx);
    assert.match(byIndex, /Jan\t10/);
    assert.doesNotMatch(byIndex, /Apr/);
    await assert.rejects(
      () => readFileTool.execute({ path: "book.xlsx", sheet: "Missing" }, ctx),
      /Sheet "Missing" not found/,
    );
  } finally {
    await temp.cleanup();
  }
});

test("buildXlsx writes explicit formula cells without treating strings as formulas", () => {
  const data = buildXlsx({
    sheet: "Calc",
    rows: [
      ["Item", "Qty", "Price", "Total"],
      ["Widget", 2, 5, { formula: "B2*C2", value: 10 }],
      ["Gadget", 1, 7, { formula: "=B3*C3", value: 7 }],
      ["=not-a-formula", "SUM(A1)", null, null],
    ],
  });
  const xml = readAllEntries(data).get("xl/worksheets/sheet1.xml")!;
  assert.match(xml, /<f>B2\*C2<\/f><v>10<\/v>/);
  assert.match(xml, /<f>B3\*C3<\/f><v>7<\/v>/);
  // Strings stay literal inline strings even when they look like formulas.
  assert.match(xml, /t="inlineStr"><is><t xml:space="preserve">=not-a-formula<\/t>/);
  assert.match(xml, /t="inlineStr"><is><t xml:space="preserve">SUM\(A1\)<\/t>/);
  assert.doesNotMatch(xml, /<f>not-a-formula/);
});

test("buildXlsx rejects an empty formula", () => {
  assert.throws(() => buildXlsx({ sheet: "S", rows: [[{ formula: "=" }]] }), /Empty formula/);
});

test("formula cells with string cached values carry t=str", () => {
  const data = buildXlsx({
    sheet: "S",
    rows: [
      [{ formula: "CONCATENATE(\"a\",\"b\")", value: "ab" }],
      [{ formula: "1+1", value: 2 }],
    ],
  });
  const sheet = readZipEntries(data).get("xl/worksheets/sheet1.xml")!.toString("utf8");
  assert.match(sheet, /<c r="A1" t="str"><f>CONCATENATE/);
  assert.match(sheet, /<c r="A2"><f>1\+1<\/f><v>2<\/v><\/c>/);
  assert.doesNotMatch(sheet, /<c r="A1"><f>/);
});

test("read_file surfaces the available worksheet names for multi-sheet workbooks", () => {
  const data = buildXlsx({
    sheets: [
      { sheet: "Summary", rows: [["Total", 3]] },
      { sheet: "Details", rows: [["Item", "Qty"], ["A", 3]] },
    ],
  });
  const text = extractXlsxText(data, { sheet: "Summary" });
  assert.equal(text, "Total\t3");
  assert.deepEqual(listXlsxSheets(data), ["Summary", "Details"]);
});

test("write_xlsx accepts JSON-stringified rows and sheets", async () => {
  const temp = await createTempWorkspace();
  try {
    const ctx: ToolContext = {
      workspace: new Workspace(temp.root),
      signal: new AbortController().signal,
      todos: { items: [] },
    };
    await writeXlsxTool.execute(
      { path: "one.xlsx", rows: JSON.stringify([["Name", "Score"], ["Alice", 42]]) },
      ctx,
    );
    const single = extractXlsxText(await readFile(join(temp.root, "one.xlsx")));
    assert.match(single, /Name\tScore/);
    assert.match(single, /Alice\t42/);

    await writeXlsxTool.execute(
      {
        path: "two.xlsx",
        sheets: JSON.stringify([
          { sheet: "A", rows: [["a1"]] },
          { sheet: "B", rows: [["b1"]] },
        ]),
      },
      ctx,
    );
    assert.deepEqual(listXlsxSheets(await readFile(join(temp.root, "two.xlsx"))), ["A", "B"]);
  } finally {
    await temp.cleanup();
  }
});

test("write_xlsx sizes columns from content and honors explicit widths", async () => {
  const temp = await createTempWorkspace();
  try {
    const ctx: ToolContext = {
      workspace: new Workspace(temp.root),
      signal: new AbortController().signal,
      todos: { items: [] },
    };
    await writeXlsxTool.execute(
      {
        path: "auto.xlsx",
        sheets: [
          { sheet: "Auto", rows: [["Name", "Long description"], ["A", "x"]] },
          { sheet: "Fixed", rows: [["a", "b"]], column_widths: [12, 30] },
        ],
      },
      ctx,
    );
    const entries = readZipEntries(await readFile(join(temp.root, "auto.xlsx")));
    const auto = entries.get("xl/worksheets/sheet1.xml")!.toString("utf8");
    const fixed = entries.get("xl/worksheets/sheet2.xml")!.toString("utf8");
    assert.match(auto, /<cols><col min="1" max="1" width="8" customWidth="1"\/><col min="2" max="2" width="18" customWidth="1"\/><\/cols>/);
    assert.match(fixed, /<col min="1" max="1" width="12" customWidth="1"\/><col min="2" max="2" width="30" customWidth="1"\/>/);
  } finally {
    await temp.cleanup();
  }
});

test("write_xlsx stores booleans as boolean cells", async () => {
  const temp = await createTempWorkspace();
  try {
    const ctx: ToolContext = {
      workspace: new Workspace(temp.root),
      signal: new AbortController().signal,
      todos: { items: [] },
    };
    await writeXlsxTool.execute(
      { path: "flags.xlsx", rows: [["enabled", true], ["disabled", false]] },
      ctx,
    );
    const xml = readZipEntries(await readFile(join(temp.root, "flags.xlsx")))
      .get("xl/worksheets/sheet1.xml")!
      .toString("utf8");
    assert.match(xml, /<c r="B1" t="b"><v>1<\/v><\/c>/);
    assert.match(xml, /<c r="B2" t="b"><v>0<\/v><\/c>/);
  } finally {
    await temp.cleanup();
  }
});

test("write_xlsx applies styles, widths and a chart", async () => {
  const temp = await createTempWorkspace();
  try {
    const ctx: ToolContext = {
      workspace: new Workspace(temp.root),
      signal: new AbortController().signal,
      todos: { items: [] },
    };
    await writeXlsxTool.execute(
      {
        path: "styled.xlsx",
        sheets: [
          {
            sheet: "Data",
            column_widths: [20, 12],
            rows: [
              [{ value: "Name", style: { bold: true, fill: "E2E8F0" } }, "Value"],
              [{ value: "alpha", style: { italic: true, color: "C00000" } }, { value: 42, style: { format: "currency" } }],
            ],
            chart: {
              type: "bar",
              title: "Totals",
              seriesName: "Revenue",
              categories: ["alpha", "beta"],
              values: [1, 2],
              position: "D2",
            },
          },
        ],
      },
      ctx,
    );
    const entries = readZipEntries(await readFile(join(temp.root, "styled.xlsx")));
    const styles = entries.get("xl/styles.xml")!.toString("utf8");
    assert.match(styles, /<b\/>/);
    assert.match(styles, /<i\/>/);
    assert.match(styles, /FFE2E8F0/);
    assert.match(styles, /FFC00000/);
    assert.match(styles, /formatCode="&quot;\$&quot;#,##0\.00"/);
    const sheet = entries.get("xl/worksheets/sheet1.xml")!.toString("utf8");
    assert.match(sheet, /<c r="A1" s="[1-9][0-9]*" t="inlineStr">/);
    assert.match(sheet, /<col min="1" max="1" width="20" customWidth="1"\/>/);
    assert.match(sheet, /<drawing r:id="rId1"\/>/);
    assert.ok(entries.get("xl/charts/chart1.xml"));
    assert.ok(entries.get("xl/drawings/drawing1.xml"));
    assert.ok(entries.get("xl/drawings/_rels/drawing1.xml.rels"));
    assert.ok(entries.get("xl/worksheets/_rels/sheet1.xml.rels"));
    const chart = entries.get("xl/charts/chart1.xml")!.toString("utf8");
    assert.match(chart, /<c:barChart>/);
    assert.match(chart, /<c:title>.*Totals.*<\/c:title>/s);
    assert.match(chart, /<c:v>2<\/c:v>/);
  } finally {
    await temp.cleanup();
  }
});

test("write_xlsx adds hyperlinks, merged cells and frozen panes", async () => {
  const temp = await createTempWorkspace();
  try {
    const ctx: ToolContext = {
      workspace: new Workspace(temp.root),
      signal: new AbortController().signal,
      todos: { items: [] },
    };
    await writeXlsxTool.execute(
      {
        path: "linked.xlsx",
        sheets: [
          {
            sheet: "Links",
            freeze: "B2",
            merges: ["A1:C1"],
            rows: [
              [{ value: "Site", link: "https://example.com/docs" }, "Value"],
              ["alpha", 1],
            ],
            chart: {
              type: "line",
              categories: ["a"],
              values: [1],
              position: "E2",
            },
          },
        ],
      },
      ctx,
    );
    const entries = readZipEntries(await readFile(join(temp.root, "linked.xlsx")));
    const sheet = entries.get("xl/worksheets/sheet1.xml")!.toString("utf8");
    assert.match(sheet, /<mergeCells count="1"><mergeCell ref="A1:C1"\/><\/mergeCells>/);
    assert.match(sheet, /<pane xSplit="1" ySplit="1" topLeftCell="B2" activePane="bottomRight" state="frozen"\/>/);
    assert.match(sheet, /<hyperlink ref="A1" r:id="rId2"\/>/);
    const rels = entries.get("xl/worksheets/_rels/sheet1.xml.rels")!.toString("utf8");
    assert.match(rels, /Id="rId1"[^>]*relationships\/drawing/);
    assert.match(rels, /Id="rId2"[^>]*relationships\/hyperlink" Target="https:\/\/example\.com\/docs" TargetMode="External"/);
  } finally {
    await temp.cleanup();
  }
});
