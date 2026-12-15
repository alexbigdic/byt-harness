import assert from "node:assert/strict";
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
  assert.match(WEB_UI, /id="export"/);
  assert.match(WEB_UI, /\/export/);
  assert.match(WEB_UI, /line\(\(out\.textContent \? /);
  assert.match(WEB_UI, /id="tokens"/);
  assert.match(WEB_UI, /event === 'usage'/);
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
