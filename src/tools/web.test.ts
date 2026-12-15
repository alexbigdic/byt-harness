import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import {
  decodeHtmlEntities,
  fetchPublicUrl,
  htmlToText,
  isBlockedAddress,
  isBlockedHostname,
  parseDuckDuckGoHtml,
} from "./web.js";

test("blocks loopback, private, link-local and metadata addresses", () => {
  for (const address of [
    "127.0.0.1",
    "10.1.2.3",
    "172.16.0.1",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "0.0.0.0",
    "::1",
    "::",
    "fd00::1",
    "fe80::1",
    "::ffff:127.0.0.1",
  ]) {
    assert.equal(isBlockedAddress(address), true, address);
  }
  assert.equal(isBlockedAddress("8.8.8.8"), false);
  assert.equal(isBlockedAddress("1.1.1.1"), false);
  assert.equal(isBlockedAddress("2606:4700:4700::1111"), false);
  assert.equal(isBlockedHostname("localhost"), true);
  assert.equal(isBlockedHostname("metadata.google.internal"), true);
  assert.equal(isBlockedHostname("example.com"), false);
});

test("fetch_url refuses a loopback server without connecting", async () => {
  const server = createServer((_request, response) => response.end("secret"));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await assert.rejects(
      () => fetchPublicUrl(`http://127.0.0.1:${port}/`),
      /Blocked address/,
    );
    await assert.rejects(() => fetchPublicUrl("file:///etc/passwd"), /Unsupported URL scheme/);
    await assert.rejects(() => fetchPublicUrl("http://user:pass@example.com/"), /credentials/);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("converts HTML to readable text", () => {
  const html =
    "<html><head><title>t</title><style>body{color:red}</style></head>" +
    "<body><!-- comment --><h1>Title &amp; more</h1><p>Hello <b>world</b>.</p>" +
    "<script>alert(1)</script><ul><li>one</li><li>two</li></ul></body></html>";
  assert.equal(htmlToText(html), "Title & more\n\nHello world .\n\none\ntwo");
  assert.equal(decodeHtmlEntities("&lt;x&gt; &#65; &#x42; &nbsp;"), "<x> A B \u00a0");
});

test("parses DuckDuckGo result pages and unwraps redirect links", () => {
  const html = `
    <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa&amp;rut=1">First &amp; best</a>
    <a class="result__snippet" href="#">Snippet <b>one</b></a>
    <a rel="nofollow" class="result__a" href="https://example.org/b">Second</a>
    <a class="result__snippet" href="#">Snippet two</a>`;
  assert.deepEqual(parseDuckDuckGoHtml(html), [
    { title: "First & best", url: "https://example.com/a", snippet: "Snippet one" },
    { title: "Second", url: "https://example.org/b", snippet: "Snippet two" },
  ]);
});
