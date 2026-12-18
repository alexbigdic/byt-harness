import { readFile, readdir, stat } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import {
  cosineSimilarity,
  HashedEmbeddingProvider,
  type EmbeddingProvider,
} from "../memory/embedding.js";
import { tokenize } from "../memory/tokens.js";

export interface Chunk {
  id: string;
  path: string;
  startLine: number;
  endLine: number;
  heading?: string;
  text: string;
}

export interface ChunkHit extends Chunk {
  score: number;
}

export interface DocumentIndexOptions {
  root: string;
  maxFiles?: number;
  maxFileBytes?: number;
  maxChunks?: number;
  chunkLines?: number;
  chunkOverlap?: number;
  /** Vector provider for hybrid ranking; defaults to local hashed n-grams. */
  embedding?: EmbeddingProvider | null;
}

export interface DocumentIndexStats {
  files: number;
  chunks: number;
  skipped: number;
}

const IGNORED = new Set([
  ".git", "node_modules", "dist", "build", "coverage", ".next", ".cache", ".byt",
  "__pycache__", ".venv", "venv", ".pnpm-store", "target", "vendor",
]);
const BINARY_EXTENSIONS = new Set([
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".pdf", ".zip", ".gz", ".tgz",
  ".docx", ".xlsx", ".pptx", ".wasm", ".so", ".dylib", ".dll", ".exe", ".bin",
  ".mp3", ".mp4", ".woff", ".woff2", ".ttf",
]);

const BM25_K1 = 1.2;
const BM25_B = 0.75;

/**
 * In-memory lexical chunk index over a workspace. Chunks carry their path and
 * nearest Markdown heading, which are also indexed to make retrieval structural.
 */
export class DocumentIndex {
  private cached: { chunks: Chunk[]; stats: DocumentIndexStats } | undefined;

  constructor(readonly options: DocumentIndexOptions) {}

  async build(): Promise<Chunk[]> {
    if (this.cached) return this.cached.chunks;
    const maxFiles = this.options.maxFiles ?? 2000;
    const maxFileBytes = this.options.maxFileBytes ?? 1024 * 1024;
    const maxChunks = this.options.maxChunks ?? 20000;
    const chunkLines = this.options.chunkLines ?? 60;
    const overlap = Math.min(chunkLines - 1, this.options.chunkOverlap ?? 10);
    const chunks: Chunk[] = [];
    let files = 0;
    let skipped = 0;

    const visit = async (dir: string): Promise<void> => {
      if (chunks.length >= maxChunks || files >= maxFiles) return;
      let entries;
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (chunks.length >= maxChunks || files >= maxFiles) return;
        if (entry.name.startsWith(".") && entry.name !== ".github") continue;
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          if (IGNORED.has(entry.name)) continue;
          await visit(full);
          continue;
        }
        if (!entry.isFile()) continue;
        const extension = entry.name.slice(entry.name.lastIndexOf(".")).toLowerCase();
        if (BINARY_EXTENSIONS.has(extension)) {
          skipped += 1;
          continue;
        }
        const info = await stat(full).catch(() => null);
        if (info === null || info.size === 0 || info.size > maxFileBytes) {
          skipped += 1;
          continue;
        }
        const text = await readFile(full, "utf8").catch(() => null);
        if (text === null || text.includes("\0")) {
          skipped += 1;
          continue;
        }
        files += 1;
        const rel = relative(this.options.root, full).split(sep).join("/");
        for (const chunk of chunkFile(rel, text, chunkLines, overlap)) {
          chunks.push(chunk);
          if (chunks.length >= maxChunks) break;
        }
      }
    };
    await visit(this.options.root);
    this.cached = { chunks, stats: { files, chunks: chunks.length, skipped } };
    return chunks;
  }

  stats(): DocumentIndexStats | undefined {
    return this.cached?.stats;
  }

  async search(
    query: string,
    options: { limit?: number; path?: string } = {},
  ): Promise<ChunkHit[]> {
    const terms = [...new Set(tokenize(query))];
    if (terms.length === 0) return [];
    let chunks = await this.build();
    if (options.path) {
      const prefix = options.path.replace(/^\.\//, "").replace(/\/$/, "");
      chunks = chunks.filter(
        (chunk) => chunk.path === prefix || chunk.path.startsWith(`${prefix}/`),
      );
    }
    if (chunks.length === 0) return [];

    const documents = chunks.map((chunk) => {
      const counts = new Map<string, number>();
      const add = (tokens: string[], weight = 1): void => {
        for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + weight);
      };
      add(tokenize(chunk.text));
      add(tokenize(chunk.path), 2);
      if (chunk.heading) add(tokenize(chunk.heading), 2);
      let length = 0;
      for (const count of counts.values()) length += count;
      return { chunk, counts, length };
    });
    const averageLength =
      documents.reduce((sum, doc) => sum + doc.length, 0) / Math.max(1, documents.length);

    const hits: ChunkHit[] = [];
    for (const doc of documents) {
      let score = 0;
      for (const term of terms) {
        const tf = doc.counts.get(term) ?? 0;
        if (tf === 0) continue;
        const df = documents.filter((other) => other.counts.has(term)).length;
        const idf = Math.log(1 + (documents.length - df + 0.5) / (df + 0.5));
        const norm = 1 - BM25_B + (BM25_B * doc.length) / Math.max(1, averageLength);
        score += idf * ((tf * (BM25_K1 + 1)) / (tf + BM25_K1 * norm));
      }
      if (score > 0) hits.push({ ...doc.chunk, score: Math.round(score * 1000) / 1000 });
    }
    hits.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path) || a.startLine - b.startLine);

    const embedding =
      this.options.embedding === undefined ? new HashedEmbeddingProvider() : this.options.embedding;
    let vectorHits: Array<{ chunk: Chunk; score: number }> = [];
    if (embedding) {
      try {
        const vectors = await embedding.embed([
          query,
          ...chunks.map((chunk) => `${chunk.heading ?? ""} ${chunk.text} ${chunk.path}`),
        ]);
        const queryVector = vectors[0]!;
        vectorHits = chunks
          .map((chunk, index) => ({ chunk, score: cosineSimilarity(queryVector, vectors[index + 1]!) }))
          .filter((hit) => hit.score >= 0.35)
          .sort(
            (a, b) =>
              b.score - a.score ||
              a.chunk.path.localeCompare(b.chunk.path) ||
              a.chunk.startLine - b.chunk.startLine,
          );
      } catch {
        // Optional vector backend; lexical ranking stays available.
        vectorHits = [];
      }
    }

    const fused = new Map<string, number>();
    const fuse = (ids: string[]): void => {
      ids.forEach((id, rank) => {
        fused.set(id, (fused.get(id) ?? 0) + 1 / (60 + rank + 1));
      });
    };
    fuse(hits.map((hit) => hit.id));
    fuse(vectorHits.map((hit) => hit.chunk.id));
    const byId = new Map<string, Chunk>([
      ...chunks.map((chunk) => [chunk.id, chunk] as const),
    ]);
    const merged: ChunkHit[] = [...fused.entries()]
      .map(([id, score]) => ({ ...byId.get(id)!, score: Math.round(score * 10000) / 10000 }))
      .sort(
        (a, b) =>
          b.score - a.score || a.path.localeCompare(b.path) || a.startLine - b.startLine,
      );
    return merged.slice(0, Math.max(1, Math.min(50, options.limit ?? 8)));
  }
}

function chunkFile(path: string, text: string, chunkLines: number, overlap: number): Chunk[] {
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  const chunks: Chunk[] = [];
  const headingAt: Array<string | undefined> = [];
  let current: string | undefined;
  for (const line of lines) {
    const match = /^#{1,6}\s+(.+)$/.exec(line);
    if (match) current = match[1]!.trim();
    headingAt.push(current);
  }
  let start = 0;
  while (start < lines.length) {
    const end = Math.min(lines.length, start + chunkLines);
    const heading = headingAt[start] ?? headingAt[end - 1];
    const body = lines.slice(start, end).join("\n");
    if (body.trim() !== "") {
      chunks.push({
        id: `${path}:${start + 1}`,
        path,
        startLine: start + 1,
        endLine: end,
        ...(heading ? { heading } : {}),
        text: body,
      });
    }
    if (end >= lines.length) break;
    start = Math.max(start + 1, end - overlap);
  }
  return chunks;
}
