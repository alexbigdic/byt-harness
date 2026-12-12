import assert from "node:assert/strict";
import { test } from "node:test";
import { buildSystemPrompt } from "./prompt.js";

test("system prompt guides office tool selection", () => {
  const prompt = buildSystemPrompt({ workspace: "/work", mode: "ask" });
  assert.match(prompt, /write_xlsx\/write_docx\/write_pptx/);
  assert.match(prompt, /read_file extracts text from \.docx\/\.xlsx\/\.pptx\/\.pdf/);
  assert.match(prompt, /pass sheet to pick an XLSX worksheet/);
});

test("system prompt reflects permission mode", () => {
  assert.match(
    buildSystemPrompt({ workspace: "/w", mode: "read-only" }),
    /Read-only mode is active/,
  );
  assert.match(
    buildSystemPrompt({ workspace: "/w", mode: "plan" }),
    /Plan mode is active/,
  );
});
