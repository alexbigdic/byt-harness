import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { WEB_UI } from "./web.js";

test("web UI embeds a syntactically valid script and loads session history", () => {
  const match = WEB_UI.match(/<script>([\s\S]*)<\/script>/);
  assert.ok(match?.[1], "script block is present");
  assert.doesNotThrow(() => new Function(match[1]!));
  assert.match(WEB_UI, /async function openSession\(id\)/);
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
