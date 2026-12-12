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
  assert.match(WEB_UI, /out\.textContent \+= \(out\.textContent/);
  assert.match(WEB_UI, /id="tokens"/);
  assert.match(WEB_UI, /event === 'usage'/);
  assert.match(WEB_UI, /function shortTitle/);
  assert.match(WEB_UI, /function when/);
  assert.doesNotMatch(WEB_UI, /JSON\.stringify\(\{prompt,session\}\)/);
});
