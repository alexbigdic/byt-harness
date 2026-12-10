import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { extractPdfText } from "./pdf.js";

function hasPdftotext(): boolean {
  return spawnSync("pdftotext", ["-v"], { stdio: "ignore" }).status === 0;
}

function minimalPdf(text: string): Buffer {
  const escaped = text.replace(/[\\()]/g, (c) => `\\${c}`);
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    "",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  const stream = `BT /F1 18 Tf 20 120 Td (${escaped}) Tj ET`;
  objects[3] = `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`;
  let body = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(Buffer.byteLength(body));
    body += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const xref = Buffer.byteLength(body);
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) body += `${String(offset).padStart(10, "0")} 00000 n \n`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body);
}

test("extracts text from a PDF when pdftotext is available", { skip: !hasPdftotext() }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "byt-pdf-"));
  try {
    const path = join(dir, "sample.pdf");
    await writeFile(path, minimalPdf("Hello PDF"));
    assert.match(await extractPdfText(path), /Hello PDF/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("read_file extracts PDF text", { skip: !hasPdftotext() }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "byt-pdf-"));
  try {
    await writeFile(join(dir, "sample.pdf"), minimalPdf("Hello PDF"));
    const { readFileTool } = await import("../tools/fs.js");
    const { Workspace } = await import("../workspace.js");
    const result = await readFileTool.execute(
      { path: "sample.pdf" },
      {
        workspace: new Workspace(dir),
        signal: new AbortController().signal,
        todos: { items: [] },
      },
    );
    assert.match(result, /sample\.pdf/);
    assert.match(result, /Hello PDF/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
