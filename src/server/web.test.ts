import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { WEB_UI } from "./web.js";

test("web UI embeds a syntactically valid script and loads session history", () => {
  const match = WEB_UI.match(/<script>([\s\S]*)<\/script>/);
  assert.ok(match?.[1], "script block is present");
  assert.doesNotThrow(() => new Function(match[1]!));
  assert.match(WEB_UI, /async function openSession\(id, keepTokens = false\)/);
  assert.match(WEB_UI, /\/api\/sessions\/' \+ encodeURIComponent\(id\)/);
  assert.match(WEB_UI, /sessionId:activeId/);
  assert.match(WEB_UI, /e\.key !== 'Enter'/);
  assert.match(WEB_UI, /class="composer"/);
  assert.match(WEB_UI, /async function boot/);
  assert.match(WEB_UI, /async function forkSession/);
  assert.match(WEB_UI, /\/fork'/);
  assert.match(WEB_UI, /id="export"/);
  assert.match(WEB_UI, /\/export/);
  assert.match(WEB_UI, /line\(\(out\.textContent \? /);
  assert.match(WEB_UI, /id="tokens"/);
  assert.match(WEB_UI, /event === 'usage'/);
  assert.match(WEB_UI, /value\.decision && !value\.decision\.allowed/);
  assert.match(WEB_UI, /function showApproval/);
  assert.match(WEB_UI, /\/api\/approvals\//);
  assert.match(WEB_UI, /function shortTitle/);
  assert.match(WEB_UI, /function when/);
  assert.doesNotMatch(WEB_UI, /JSON\.stringify\(\{prompt,session\}\)/);
});

test("web UI supports image attachments", () => {
  assert.match(WEB_UI, /id="files"[^>]*type="file"[^>]*accept="image\/png,image\/jpeg,image\/webp,image\/gif"/);
  assert.match(WEB_UI, /id="previews"/);
  assert.match(WEB_UI, /id="attach"/);
  assert.match(WEB_UI, /function addFiles\(files\)/);
  assert.match(WEB_UI, /function renderPreviews\(\)/);
  assert.match(WEB_UI, /readAsDataURL/);
  assert.match(WEB_UI, /MAX_IMAGES = 4, MAX_IMAGE_BYTES = 2 \* 1024 \* 1024/);
  assert.match(WEB_UI, /addEventListener\('paste'/);
  assert.match(WEB_UI, /addEventListener\('drop'/);
  assert.match(WEB_UI, /images\.length\?\{images\}:\{\}/);
  assert.match(WEB_UI, /imageThumb\(image\.url/);
});

test("web UI renders assistant Markdown safely", () => {
  const script = WEB_UI.match(/<script>([\s\S]*)<\/script>/)![1]!;
  const start = script.indexOf("function escapeHtml");
  const end = script.indexOf("function nearBottom");
  assert.ok(start > 0 && end > start);
  const factory = new Function(`${script.slice(start, end)}; return { renderMarkdown };`) as () => {
    renderMarkdown(text: string): string;
  };
  const { renderMarkdown } = factory();
  assert.equal(renderMarkdown("# Hi\n\n- a\n- b"), "<h1>Hi</h1><ul><li>a</li><li>b</li></ul>");
  assert.equal(
    renderMarkdown("**bold** and `code`"),
    "<p><strong>bold</strong> and <code>code</code></p>",
  );
  assert.equal(
    renderMarkdown("```js\nconst x = 1 < 2;\n```"),
    '<pre class="code"><code>const x = 1 &lt; 2;</code></pre>',
  );
  assert.equal(renderMarkdown("[x](javascript:alert(1))"), "<p>x (javascript:alert(1))</p>");
  assert.equal(
    renderMarkdown("| Name | Value |\n| --- | --- |\n| a | 1 |"),
    "<table><thead><tr><th>Name</th><th>Value</th></tr></thead><tbody><tr><td>a</td><td>1</td></tr></tbody></table>",
  );
  assert.equal(
    renderMarkdown("[docs](https://example.com/a)"),
    '<p><a href="https://example.com/a" target="_blank" rel="noreferrer">docs</a></p>',
  );
  assert.equal(renderMarkdown("hello world"), "<p>hello world</p>");
});

test("web UI shows the package version", () => {
  const { version } = JSON.parse(
    readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
  ) as { version: string };
  assert.ok(WEB_UI.includes(`web v${version}`), `expected web v${version}`);
});

test("web UI has a mobile session drawer", () => {
  assert.match(WEB_UI, /id="menu"/);
  assert.match(WEB_UI, /@media\(max-width:700px\)/);
  assert.match(WEB_UI, /aside\.open\{transform:none/);
  assert.match(WEB_UI, /classList\.toggle\('open'\)/);
});

test("web UI can override the model and shows cost", () => {
  assert.match(WEB_UI, /id="model"/);
  assert.match(WEB_UI, /modelOverride/);
  assert.match(WEB_UI, /byt_model/);
  assert.match(WEB_UI, /model:modelOverride/);
  assert.match(WEB_UI, /tokens\.cost \+= value\.cost/);
  assert.match(WEB_UI, /function money\(value\)/);
});

test("web UI renders tool edits as escaped, bounded diffs", () => {
  const script = WEB_UI.match(/<script>([\s\S]*)<\/script>/)![1]!;
  const start = script.indexOf("function escapeHtml");
  const end = script.indexOf("function linkify");
  assert.ok(start > 0 && end > start);
  const factory = new Function(
    `${script.slice(start, end)}; return { toolCallHtml, summaryDiffLines };`,
  ) as () => {
    toolCallHtml(name: string, input: unknown): string;
    summaryDiffLines(summary: string): Array<{ kind: string; text: string }> | null;
  };
  const { toolCallHtml, summaryDiffLines } = factory();

  const edit = toolCallHtml("edit_file", {
    path: "src/a.ts",
    old_string: "const a = 1 < 2;",
    new_string: "const a = 3;",
  });
  assert.match(edit, /→ edit_file <span>src\/a\.ts<\/span>/);
  assert.ok(edit.includes('<span class="dline del">-const a = 1 &lt; 2;</span>'));
  assert.ok(edit.includes('<span class="dline add">+const a = 3;</span>'));
  assert.ok(!edit.includes("1 < 2;"));

  const batch = toolCallHtml("edit_file", {
    path: "a.txt",
    edits: JSON.stringify([
      { old_string: "one", new_string: "two" },
      { old_string: "x", new_string: "y" },
    ]),
  });
  assert.ok(batch.includes("@@ edit 2 @@"));
  assert.ok(batch.includes("+two"));
  assert.ok(batch.includes("+y"));

  const content = Array.from({ length: 85 }, (_, index) => `line ${index + 1}`).join("\n");
  const write = toolCallHtml("write_file", { path: "big.txt", content });
  assert.ok(write.includes("+line 1</span>"));
  assert.ok(write.includes("+line 80</span>"));
  assert.ok(!write.includes("+line 81</span>"));
  assert.ok(write.includes("… +5 more lines"));

  const contextual = toolCallHtml("edit_file", {
    path: "a.txt",
    old_string: "keep\nold",
    new_string: "keep\nnew",
  });
  assert.ok(contextual.includes('<span class="dline"> keep</span>'));
  assert.ok(!contextual.includes("-keep"));
  assert.ok(!contextual.includes("+keep"));
  assert.ok(contextual.includes('<span class="dline del">-old</span>'));
  assert.ok(contextual.includes('<span class="dline add">+new</span>'));

  const run = toolCallHtml("run_command", { command: "echo <hi>" });
  assert.ok(run.includes("$ echo &lt;hi&gt;"));
  assert.ok(!run.includes('pre class="diff"'));

  const summary = summaryDiffLines(
    "edit_file src/a.ts (1 match)\n--- src/a.ts (current)\n+++ src/a.ts (proposed)\n context\n-old\n+new\n[diff truncated]",
  );
  assert.deepEqual(
    summary?.map((item) => item.kind),
    ["meta", "meta", "meta", "context", "del", "add", "context"],
  );
  assert.equal(summaryDiffLines("edit_file a (no changes)"), null);
  assert.equal(summaryDiffLines("run_command $ ls"), null);
});

test("web UI wires diff review into live runs, history and approvals", () => {
  assert.match(WEB_UI, /function appendToolCall\(name, input\)/);
  assert.match(WEB_UI, /event === 'tool_start'\) appendToolCall\(value\.name, value\.input \|\| \{\}\)/);
  assert.match(WEB_UI, /appendToolCall\(call\.function\.name, parseArgs\(call\.function\.arguments\)\)/);
  assert.match(WEB_UI, /const diff = summaryDiffLines\(value\.summary \|\| ''\)/);
  assert.match(WEB_UI, /body\.innerHTML = renderDiffLines\(diff, 120\)/);
  assert.match(WEB_UI, /pre\.diff \.dline\.add/);
  assert.match(WEB_UI, /pre\.diff \.dline\.del/);
});

test("web UI searches sessions and renders matching snippets", () => {
  assert.match(WEB_UI, /id="session-search"[^>]*type="search"[^>]*aria-label="Search sessions"/);
  assert.match(WEB_UI, /function sessionItem\(s, snippet\)/);
  assert.match(WEB_UI, /async function searchSessions\(\)/);
  assert.match(WEB_UI, /\/api\/sessions\/search\?q=' \+ encodeURIComponent\(query\) \+ '&limit=30'/);
  assert.match(WEB_UI, /if \(searchQuery\) return searchSessions\(\)/);
  assert.match(WEB_UI, /excerpt\.className = 'snippet'; excerpt\.textContent = String\(snippet\)/);
  assert.match(WEB_UI, /No matching sessions/);
  assert.match(WEB_UI, /function clearSearch\(\)/);
  assert.match(WEB_UI, /clearSearch\(\); clearEdit\(\); clearResumable\(\);\s+const meta = await r\.json\(\)/);
  assert.match(WEB_UI, /id="resume-run"[^>]*type="button">Resume run/);
  assert.match(WEB_UI, /async function resumeRun\(\)/);
  assert.match(WEB_UI, /resumable = data\.run \|\| null/);
  assert.match(WEB_UI, /<select id="model"[^>]*aria-label="Model for new runs"/);
  assert.match(WEB_UI, /if \(seq !== searchSeq \|\| query !== searchQuery\) return \[\]/);
  assert.match(WEB_UI, /setTimeout\(\(\) => \{ searchTimer = null; void sessions\(\); \}, 180\)/);
  assert.match(WEB_UI, /addEventListener\('input', onSessionSearch\)/);
  assert.match(WEB_UI, /li \.snippet\{display:block;width:100%/);
  assert.match(WEB_UI, /row\.className = 'session-row';\s+row\.append\(label, pin, rename, fork, remove\)/);
  assert.match(WEB_UI, /#sessions \.session-row\{display:flex;align-items:center;gap:4px;min-width:0\}/);
  assert.match(WEB_UI, /button\.mini\{width:auto;margin:0;flex:0 0 auto/);
});

test("web UI detects mention and command contexts and replaces suggestions", () => {
  const script = WEB_UI.match(/<script>([\s\S]*)<\/script>/)![1]!;
  const start = script.indexOf("function escapeHtml");
  const end = script.indexOf("function linkify");
  assert.ok(start > 0 && end > start);
  const factory = new Function(
    `${script.slice(start, end)}; return { detectSuggestionContext, rankCommands, suggestionReplacement };`,
  ) as () => {
    detectSuggestionContext(
      value: string,
      cursor: number,
    ): { kind: string; start: number; end: number; query: string } | null;
    rankCommands(
      commands: Array<{ name: string; description?: string }>,
      query: string,
    ): Array<{ name: string; description?: string }>;
    suggestionReplacement(
      value: string,
      start: number,
      end: number,
      insert: string,
    ): { value: string; cursor: number };
  };
  const { detectSuggestionContext, rankCommands, suggestionReplacement } = factory();

  assert.deepEqual(detectSuggestionContext("explain @src/ha", 15), {
    kind: "file",
    start: 8,
    end: 15,
    query: "src/ha",
  });
  assert.deepEqual(detectSuggestionContext("look @har then", 9), {
    kind: "file",
    start: 5,
    end: 9,
    query: "har",
  });
  assert.equal(detectSuggestionContext("user@example.com", 10), null);
  assert.equal(detectSuggestionContext("@har done", 5), null);
  assert.deepEqual(detectSuggestionContext("/rev", 4), {
    kind: "command",
    start: 0,
    end: 4,
    query: "rev",
  });
  assert.deepEqual(detectSuggestionContext("/review", 3), {
    kind: "command",
    start: 0,
    end: 3,
    query: "re",
  });
  assert.equal(detectSuggestionContext("/review src", 11), null);
  assert.equal(detectSuggestionContext("see /review", 11), null);
  assert.equal(detectSuggestionContext("", 0), null);

  const commands = [
    { name: "run", description: "Run something" },
    { name: "review", description: "Review code" },
    { name: "rename", description: "Rename a session" },
  ];
  assert.deepEqual(
    rankCommands(commands, "re").map((command) => command.name),
    ["rename", "review"],
  );
  assert.deepEqual(
    rankCommands(commands, "REV").map((command) => command.name),
    ["review"],
  );
  assert.deepEqual(rankCommands(commands, "").map((command) => command.name), [
    "rename",
    "review",
    "run",
  ]);

  assert.deepEqual(suggestionReplacement("see @ha now", 4, 7, "@src/harness.ts"), {
    value: "see @src/harness.ts now",
    cursor: 19,
  });
  assert.deepEqual(suggestionReplacement("check @ha", 6, 9, "@src/harness.ts"), {
    value: "check @src/harness.ts ",
    cursor: 22,
  });
  assert.deepEqual(suggestionReplacement("/rev", 0, 4, "/review"), {
    value: "/review ",
    cursor: 8,
  });
  assert.deepEqual(suggestionReplacement("ask @h\nmore", 4, 6, "@harness.ts"), {
    value: "ask @harness.ts\nmore",
    cursor: 15,
  });
});

test("web UI wires suggestion autocomplete into the composer", () => {
  assert.match(WEB_UI, /id="suggestions" class="suggestions hidden" role="listbox" aria-label="Suggestions"/);
  assert.match(WEB_UI, /function updateSuggestions\(\)/);
  assert.match(WEB_UI, /function renderSuggestions\(\)/);
  assert.match(WEB_UI, /function hideSuggestions\(\)/);
  assert.match(WEB_UI, /function highlightSuggestion\(\)/);
  assert.match(WEB_UI, /function applySuggestion\(index\)/);
  assert.match(WEB_UI, /async function loadMentionSuggestions\(context, seq\)/);
  assert.match(WEB_UI, /async function loadCommands\(\)/);
  assert.match(WEB_UI, /\/api\/mentions\?q=' \+ encodeURIComponent\(context\.query\) \+ '&limit=8'/);
  assert.match(WEB_UI, /apiFetch\('\/api\/commands'\)/);
  assert.match(WEB_UI, /button\.className = 'suggestion' \+ \(index === suggestionIndex \? ' active' : ''\)/);
  assert.match(WEB_UI, /button\.setAttribute\('role', 'option'\)/);
  assert.match(WEB_UI, /name\.textContent = suggestionKind === 'file' \? '@' \+ item\.path : '\/' \+ item\.name/);
  assert.match(WEB_UI, /desc\.textContent = item\.description/);
  assert.match(WEB_UI, /button\.onmousedown = \(event\) => \{ event\.preventDefault\(\); applySuggestion\(index\); \}/);
  assert.match(WEB_UI, /e\.key === 'Tab' \|\| \(e\.key === 'Enter' && !e\.shiftKey\)/);
  assert.match(WEB_UI, /e\.key === 'ArrowDown' \|\| e\.key === 'ArrowUp'/);
  assert.match(WEB_UI, /e\.key === 'Escape'\) \{ e\.preventDefault\(\); hideSuggestions\(\); return; \}/);
  assert.match(WEB_UI, /addEventListener\('input', updateSuggestions\)/);
  assert.match(WEB_UI, /await loadCommands\(\);/);
  assert.match(WEB_UI, /\.suggestions \.suggestion\{display:flex;align-items:center;width:100%/);
});

test("web UI supports code copy, message edit/regenerate and pinned sessions", () => {
  assert.match(WEB_UI, /\.md pre\.code\{position:relative;/);
  assert.match(WEB_UI, /\.md pre\.code \.copy-code\{position:absolute;top:6px;right:6px/);
  assert.match(WEB_UI, /function decorateCodeBlocks\(root\)/);
  assert.match(WEB_UI, /button\.className = 'copy-code'; button\.textContent = 'Copy'/);
  assert.match(WEB_UI, /decorateCodeBlocks\(assistantBlock\)/);
  assert.match(WEB_UI, /decorateCodeBlocks\(block\)/);
  assert.match(WEB_UI, /async function copyText\(text\)/);
  assert.match(WEB_UI, /navigator\.clipboard && navigator\.clipboard\.writeText/);
  assert.match(WEB_UI, /document\.execCommand\('copy'\)/);
  assert.match(WEB_UI, /event\.target\.closest\('button\.copy-code'\)/);
  assert.match(WEB_UI, /target\.textContent = ok \? 'Copied' : 'Copy failed'/);

  assert.match(WEB_UI, /id="edit-banner" class="edit-banner hidden"/);
  assert.match(WEB_UI, /id="edit-cancel"/);
  assert.match(WEB_UI, /\$\('edit-cancel'\)\.onclick = cancelEdit/);
  assert.match(WEB_UI, /function beginEdit\(sessionId, atMessage, message\)/);
  assert.match(WEB_UI, /label: 'Edit', title: 'Edit this message and resend as a branch'/);
  assert.match(WEB_UI, /label: 'Regenerate'/);
  assert.match(WEB_UI, /onClick: \(\) => beginEdit\(id, index, m\)/);
  assert.match(WEB_UI, /branchAndRun\(id, lastUserBefore, target\.content \|\| '', target\.images \|\| \[\]\)/);
  assert.match(WEB_UI, /async function branchAndRun\(sourceId, atMessage, promptText, images\)/);
  assert.match(WEB_UI, /async function forkSessionAt\(sourceId, atMessage\)/);
  assert.match(WEB_UI, /body: JSON\.stringify\(\{atMessage\}\)/);
  assert.match(WEB_UI, /if \(editing\) \{\s+const target = editing;\s+setStatus\('creating branch…'\)/);

  assert.match(WEB_UI, /button\.mini\.pinned\{color:#f0c86a;opacity:1\}/);
  assert.match(WEB_UI, /pin\.textContent = s\.pinned \? '★' : '☆'/);
  assert.match(WEB_UI, /void togglePin\(s\)/);
  assert.match(WEB_UI, /body: JSON\.stringify\(\{pinned: !s\.pinned\}\)/);
  assert.match(WEB_UI, /row\.append\(label, pin, rename, fork, remove\)/);
  assert.match(WEB_UI, /async function togglePin\(s\)/);
});
