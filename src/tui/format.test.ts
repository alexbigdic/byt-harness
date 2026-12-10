import assert from "node:assert/strict";
import test from "node:test";
import { approvalText, inlineTokens, parseMarkdown, toolResultText, toolStartText } from "./format.js";

test("parses headings, bullets, code fences and paragraphs", () => {
  const blocks = parseMarkdown("# Title\n\n- one\n- two\n\n```ts\nconst x = 1;\n```\n\nDone.");
  assert.deepEqual(
    blocks.map((block) => block.kind),
    ["heading", "bullet", "bullet", "code", "paragraph"],
  );
  assert.equal(blocks[3]?.kind === "code" ? blocks[3].language : "", "ts");
  assert.equal(blocks[3]?.kind === "code" ? blocks[3].text : "", "const x = 1;");
});

test("parses inline bold and code spans", () => {
  assert.deepEqual(inlineTokens("a **b** `c` d"), [
    { text: "a " },
    { text: "b", bold: true },
    { text: " " },
    { text: "c", code: true },
    { text: " d" },
  ]);
});

test("formats edit previews with removed and added lines", () => {
  const text = toolStartText("edit_file", { path: "a.ts", old_string: "old", new_string: "new" });
  assert.match(text, /edit_file a\.ts/);
  assert.match(text, /- old/);
  assert.match(text, /\+ new/);
});

test("formats write previews and truncates long content", () => {
  const text = toolStartText("write_file", { path: "a.txt", content: "1\n2\n3\n4\n5\n6\n7\n8\n9" });
  assert.match(text, /write_file a\.txt/);
  assert.match(text, /\+ 1/);
  assert.match(text, /\+ … \+1 lines/);
});

test("truncates tool results and approval summaries", () => {
  assert.equal(toolResultText("1\n2\n3", 2), "1\n2\n… +1 lines");
  assert.equal(approvalText("a\nb\nc", 2), "a\n… +2 lines");
});
