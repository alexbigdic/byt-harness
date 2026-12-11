interface ReadCacheEntry {
  fingerprint: string;
  result: string;
  chars: number;
}

const MAX_ENTRIES = 64;
const MAX_CHARS = 8_000_000;
const cache = new Map<string, ReadCacheEntry>();
let hits = 0;
let misses = 0;

/** Key by workspace file + extraction kind + requested line window. */
export function readCacheKey(
  path: string,
  kind: "text" | "office" | "pdf",
  offset: number | undefined,
  limit: number | undefined,
  variant?: string,
): string {
  return `${path}\0${kind}\0${offset ?? 1}\0${limit ?? 500}\0${variant ?? ""}`;
}

/** Text files use mtime+size; binary/Office files can pass a content hash. */
export function readFingerprint(info: { mtimeMs: number; size: number }, hash?: string): string {
  return hash ?? `${info.mtimeMs}:${info.size}`;
}

export function getCachedRead(key: string, fingerprint: string): string | undefined {
  const entry = cache.get(key);
  if (!entry || entry.fingerprint !== fingerprint) {
    misses += 1;
    return undefined;
  }
  hits += 1;
  cache.delete(key);
  cache.set(key, entry);
  return entry.result;
}

export function setCachedRead(key: string, fingerprint: string, result: string): void {
  const chars = result.length;
  cache.delete(key);
  cache.set(key, { fingerprint, result, chars });
  while (cache.size > MAX_ENTRIES || totalChars() > MAX_CHARS) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

/** Drop every cached read for a path after an in-process write/edit. */
export function invalidateReadCache(path?: string): void {
  if (path === undefined) {
    cache.clear();
    return;
  }
  const prefix = `${path}\0`;
  for (const key of cache.keys()) {
    if (key.startsWith(prefix)) cache.delete(key);
  }
}

export function readCacheStats(): { hits: number; misses: number; entries: number; chars: number } {
  return { hits, misses, entries: cache.size, chars: totalChars() };
}

export function clearReadCache(): void {
  cache.clear();
  hits = 0;
  misses = 0;
}

function totalChars(): number {
  let total = 0;
  for (const entry of cache.values()) total += entry.chars;
  return total;
}
