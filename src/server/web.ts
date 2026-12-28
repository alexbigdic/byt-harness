import { readFileSync } from "node:fs";

/** Package version shown in the header; resolved at import time. */
const VERSION = (() => {
  try {
    const raw = readFileSync(new URL("../../package.json", import.meta.url), "utf8");
    return (JSON.parse(raw) as { version?: string }).version ?? "dev";
  } catch {
    return "dev";
  }
})();

const WEB_DIR = new URL("./web/", import.meta.url);

function readAsset(name: string): string {
  return readFileSync(new URL(name, WEB_DIR), "utf8");
}

/**
 * Assemble the single-file Web UI from its standalone HTML/CSS/JS assets.
 * Assets live under src/server/web and are copied next to the built server.
 */
export const WEB_UI = (() => {
  const template = readAsset("index.html");
  return template
    .split("/*__CSS__*/")
    .join(readAsset("style.css"))
    .split("/*__JS__*/")
    .join(readAsset("app.js"))
    .split("__VERSION__")
    .join(VERSION);
})();
