import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { z } from "zod";
import { defineTool, ToolError } from "./types.js";

const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const DEFAULT_TIMEOUT_MS = 20_000;
const USER_AGENT = "byt-harness/0.1 (+https://github.com/alexbigdic/byt-harness)";

/** Addresses a web fetch must never reach (loopback, private, link-local, metadata). */
export function isBlockedAddress(address: string): boolean {
  const raw = address.trim().toLowerCase().replace(/^\[|\]$/g, "").split("%")[0] ?? "";
  if (raw === "") return true;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(raw);
  if (mapped) return isBlockedAddress(mapped[1]!);
  if (isIP(raw) === 4) {
    const [a, b] = raw.split(".").map(Number) as [number, number];
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 192 && b === 0) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a >= 224) return true;
    return false;
  }
  if (isIP(raw) === 6) {
    if (raw === "::" || raw === "::1") return true;
    if (raw.startsWith("fc") || raw.startsWith("fd")) return true;
    if (/^fe[89ab]/.test(raw)) return true;
    if (raw.startsWith("ff")) return true;
    return false;
  }
  return true;
}

export function isBlockedHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "metadata.google.internal"
  );
}

async function assertPublicUrl(url: URL): Promise<void> {
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new ToolError(`Unsupported URL scheme: ${url.protocol} (use http or https)`);
  }
  if (url.username || url.password) {
    throw new ToolError("URLs with embedded credentials are not allowed");
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  if (isBlockedHostname(hostname)) throw new ToolError(`Blocked host: ${hostname}`);
  if (isIP(hostname)) {
    if (isBlockedAddress(hostname)) throw new ToolError(`Blocked address: ${hostname}`);
    return;
  }
  let addresses;
  try {
    addresses = await lookup(hostname, { all: true, verbatim: true });
  } catch (error) {
    throw new ToolError(
      `Cannot resolve ${hostname}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (addresses.length === 0) throw new ToolError(`Cannot resolve ${hostname}`);
  for (const entry of addresses) {
    if (isBlockedAddress(entry.address)) {
      throw new ToolError(`${hostname} resolves to a blocked address (${entry.address})`);
    }
  }
}

export interface FetchOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  maxBytes?: number;
  fetchImpl?: typeof fetch;
}

export interface FetchedPage {
  url: string;
  status: number;
  contentType: string;
  text: string;
}

/** Fetch one public URL with SSRF checks, redirect re-validation and a byte cap. */
export async function fetchPublicUrl(rawUrl: string, options: FetchOptions = {}): Promise<FetchedPage> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const maxBytes = options.maxBytes ?? MAX_BODY_BYTES;
  const timeout = AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;

  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new ToolError(`Invalid URL: ${rawUrl}`);
  }

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    await assertPublicUrl(url);
    let response: Response;
    try {
      response = await fetchImpl(url, {
        redirect: "manual",
        signal,
        headers: { "user-agent": USER_AGENT, accept: "text/html, text/plain, application/json;q=0.9, */*;q=0.5" },
      });
    } catch (error) {
      if (signal.aborted) throw new ToolError(`Request timed out or was cancelled: ${url.href}`);
      throw new ToolError(
        `Request failed for ${url.href}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      await response.body?.cancel();
      if (!location) throw new ToolError(`HTTP ${response.status} without a Location header`);
      if (hop === MAX_REDIRECTS) throw new ToolError(`Too many redirects (max ${MAX_REDIRECTS})`);
      url = new URL(location, url);
      continue;
    }

    const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
    if (!response.ok) {
      await response.body?.cancel();
      throw new ToolError(`HTTP ${response.status} from ${url.href}`);
    }
    const text = await readCappedText(response, maxBytes);
    return { url: url.href, status: response.status, contentType, text };
  }
  throw new ToolError("Too many redirects");
}

async function readCappedText(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new ToolError(`Response is larger than ${maxBytes} bytes`);
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Convert HTML to readable text without a parser dependency. */
export function htmlToText(html: string): string {
  const withoutHead = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|noscript|template|svg|head)\b[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<title\b[^>]*>[\s\S]*?<\/title>/gi, "");
  const withBreaks = withoutHead
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(
      /<\/(p|div|h[1-6]|section|article|header|footer|table|ul|ol|pre|blockquote)>/gi,
      "\n\n",
    )
    .replace(/<\/(li|tr)>/gi, "\n")
    .replace(
      /<(p|div|li|tr|h[1-6]|section|article|header|footer|table|ul|ol|pre|blockquote)\b[^>]*>/gi,
      "",
    );
  const stripped = withBreaks.replace(/<[^>]+>/g, " ");
  const decoded = decodeHtmlEntities(stripped);
  return decoded
    .split("\n")
    .map((line) => line.replace(/[ \t\f\v\u00a0]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
  hellip: "…",
  mdash: "—",
  ndash: "–",
  copy: "©",
};

export function decodeHtmlEntities(text: string): string {
  return text.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, body: string) => {
    if (body.startsWith("#")) {
      const code = body[1]?.toLowerCase() === "x" ? Number.parseInt(body.slice(2), 16) : Number(body.slice(1));
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? match;
  });
}

const fetchSchema = z.object({
  url: z.string().min(1).describe("Public http(s) URL to fetch"),
  max_chars: z
    .number()
    .int()
    .min(500)
    .max(100_000)
    .optional()
    .describe("Maximum characters of text to return (default 20000)"),
});

export const fetchUrlTool = defineTool({
  name: "fetch_url",
  description:
    "Fetch a public http(s) page or document and return its text (HTML is converted " +
    "to readable text). Use it to read documentation or a specific web page; it " +
    "cannot reach local or private network addresses.",
  readOnly: false,
  parameters: fetchSchema,
  permissionKey: (input) => {
    try {
      return `fetch_url:${new URL(input.url).host}`;
    } catch {
      return "fetch_url";
    }
  },
  async execute(input, ctx) {
    const page = await fetchPublicUrl(input.url, { signal: ctx.signal });
    const text = page.contentType.includes("html") ? htmlToText(page.text) : page.text;
    const limit = input.max_chars ?? 20_000;
    const clipped =
      text.length <= limit ? text : `${text.slice(0, limit)}\n[… truncated at ${limit} characters]`;
    return `# ${page.url} (HTTP ${page.status}, ${page.contentType || "unknown type"})\n${clipped}`;
  },
});

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

/** Parse the classic DuckDuckGo HTML result page. */
export function parseDuckDuckGoHtml(html: string, limit = 10): SearchResult[] {
  const results: SearchResult[] = [];
  const linkRe = /<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  const snippetRe = /<a[^>]*class="result__snippet"[^>]*>([\s\S]*?)<\/a>/gi;
  const snippets: string[] = [];
  for (const match of html.matchAll(snippetRe)) snippets.push(clean(match[1] ?? ""));
  let index = 0;
  for (const match of html.matchAll(linkRe)) {
    if (results.length >= limit) break;
    const href = decodeHtmlEntities(match[1] ?? "");
    const url = unwrapDuckDuckGoUrl(href);
    if (!url || url.startsWith("https://duckduckgo.com/")) continue;
    results.push({ title: clean(match[2] ?? ""), url, snippet: snippets[index] ?? "" });
    index += 1;
  }
  return results;
}

function unwrapDuckDuckGoUrl(href: string): string | undefined {
  try {
    const url = new URL(href, "https://duckduckgo.com");
    const target = url.searchParams.get("uddg");
    if (target) return decodeURIComponent(target);
    if (url.protocol === "http:" || url.protocol === "https:") return url.href;
    return undefined;
  } catch {
    return undefined;
  }
}

function clean(fragment: string): string {
  return decodeHtmlEntities(fragment.replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

const searchSchema = z.object({
  query: z.string().min(1).max(400).describe("Search query"),
  limit: z.number().int().min(1).max(10).optional().describe("Maximum results (default 8)"),
});

export const webSearchTool = defineTool({
  name: "web_search",
  description:
    "Search the web and return titles, URLs and snippets. Best effort: it uses the " +
    "DuckDuckGo HTML endpoint and fails clearly when that service is unreachable. " +
    "Follow up with fetch_url to read a result.",
  readOnly: false,
  parameters: searchSchema,
  permissionKey: () => "web_search",
  async execute(input, ctx) {
    const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(input.query)}`;
    const page = await fetchPublicUrl(url, { signal: ctx.signal });
    const results = parseDuckDuckGoHtml(page.text, input.limit ?? 8);
    if (results.length === 0) {
      return `No results parsed for "${input.query}" (the search page may have changed or been blocked).`;
    }
    return results
      .map((result, index) => `${index + 1}. ${result.title}\n   ${result.url}\n   ${result.snippet}`)
      .join("\n\n");
  },
});
