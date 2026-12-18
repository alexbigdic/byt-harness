import { randomBytes } from "node:crypto";
import { appendFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
  cosineSimilarity,
  createEmbeddingProvider,
  HashedEmbeddingProvider,
  type EmbeddingProvider,
} from "./embedding.js";
import { tokenize } from "./tokens.js";

export interface MemoryRecord {
  id: string;
  text: string;
  tags: string[];
  /** Workspace the memory was saved from, or null for a global memory. */
  workspace: string | null;
  createdAt: string;
  /** Set when a near-duplicate memory was merged into this one. */
  updatedAt?: string;
  /** Runtime-only flag on add() results; never persisted. */
  merged?: boolean;
}

export interface MemoryHit extends MemoryRecord {
  score: number;
}

export interface AddMemoryInput {
  text: string;
  tags?: string[];
  workspace?: string | null;
}

export interface SearchMemoryOptions {
  workspace?: string | null;
  limit?: number;
}

const MAX_TEXT_CHARS = 4000;
const MAX_TAGS = 10;
const MAX_RECORDS = 2000;

export function defaultMemoryPath(env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
  const configured = env.BYT_MEMORY_PATH?.trim();
  return configured ? configured : join(home, ".byt-harness", "memory", "memories.jsonl");
}

const BM25_K1 = 1.2;
const BM25_B = 0.75;
const RRF_K = 60;
const MIN_VECTOR_COSINE = 0.2;
const DEDUPE_JACCARD = 0.8;
const RECENCY_HALF_LIFE_DAYS = 30;

/**
 * Append-only JSONL memory with hybrid BM25 + hashed-embedding retrieval,
 * near-duplicate merging and recency decay.
 */
export class MemoryStore {
  constructor(
    readonly path: string = defaultMemoryPath(),
    readonly embedding: EmbeddingProvider | null = new HashedEmbeddingProvider(),
  ) {}

  /** Use the configured embedding backend (remote when BYT_EMBEDDINGS_* is set). */
  static fromEnvironment(env: NodeJS.ProcessEnv = process.env): MemoryStore {
    return new MemoryStore(defaultMemoryPath(env), createEmbeddingProvider(env));
  }

  async add(input: AddMemoryInput): Promise<MemoryRecord> {
    const text = input.text.trim();
    if (!text) throw new Error("memory text must not be empty");
    if (text.length > MAX_TEXT_CHARS) {
      throw new Error(`memory text is too long (${text.length} chars; max ${MAX_TEXT_CHARS})`);
    }
    const tags = normalizeTags(input.tags ?? []);
    const record: MemoryRecord = {
      id: newMemoryId(),
      text,
      tags,
      workspace: input.workspace ?? null,
      createdAt: new Date().toISOString(),
    };
    const existing = await this.list();
    const workspace = input.workspace ?? null;
    const duplicate = existing.find(
      (entry) => entry.workspace === workspace && isNearDuplicate(entry.text, text),
    );
    if (duplicate) {
      const merged: MemoryRecord = {
        ...duplicate,
        text,
        tags: normalizeTags([...duplicate.tags, ...tags]),
        updatedAt: new Date().toISOString(),
      };
      await this.rewrite(existing.map((entry) => (entry.id === duplicate.id ? merged : entry)));
      return { ...merged, merged: true };
    }
    if (existing.length >= MAX_RECORDS) {
      throw new Error(`memory is full (${MAX_RECORDS} records); remove some with memory_forget`);
    }
    await mkdir(dirname(this.path), { recursive: true });
    await appendFile(this.path, `${JSON.stringify(record)}\n`, "utf8");
    return record;
  }

  async list(): Promise<MemoryRecord[]> {
    let raw: string;
    try {
      raw = await readFile(this.path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    const records: MemoryRecord[] = [];
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      try {
        const parsed = JSON.parse(line) as Partial<MemoryRecord>;
        if (isRecord(parsed)) records.push(parsed);
      } catch {
        // Skip corrupt lines instead of losing every memory.
      }
    }
    return records;
  }

  async remove(id: string): Promise<MemoryRecord> {
    const records = await this.list();
    const index = records.findIndex((record) => record.id === id);
    if (index === -1) throw new Error(`memory not found: ${id}`);
    const [removed] = records.splice(index, 1);
    await this.rewrite(records);
    return removed!;
  }

  private async rewrite(records: MemoryRecord[]): Promise<void> {
    const temp = `${this.path}.tmp-${process.pid}-${randomBytes(3).toString("hex")}`;
    await writeFile(temp, records.map((record) => `${JSON.stringify(record)}\n`).join(""), "utf8");
    await rename(temp, this.path);
  }

  async search(query: string, options: SearchMemoryOptions = {}): Promise<MemoryHit[]> {
    const terms = [...new Set(tokenize(query))];
    if (terms.length === 0) return [];
    const records = await this.list();
    const scoped = records.filter(
      (record) =>
        record.workspace === null ||
        options.workspace === undefined ||
        options.workspace === null ||
        record.workspace === options.workspace,
    );
    if (scoped.length === 0) return [];

    const documents = scoped.map((record) => {
      const counts = new Map<string, number>();
      const add = (tokens: string[]): void => {
        for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1);
      };
      add(tokenize(record.text));
      // Tags count twice so an explicit tag is a strong signal.
      for (const tag of record.tags) {
        add(tokenize(tag));
        add(tokenize(tag));
      }
      let length = 0;
      for (const count of counts.values()) length += count;
      return { record, counts, length };
    });
    const averageLength =
      documents.reduce((sum, doc) => sum + doc.length, 0) / Math.max(1, documents.length);
    const documentFrequency = new Map<string, number>();
    for (const term of terms) {
      documentFrequency.set(term, documents.filter((doc) => doc.counts.has(term)).length);
    }

    const now = Date.now();
    const lexicalHits: Array<{ record: MemoryRecord; score: number }> = [];
    for (const doc of documents) {
      let score = 0;
      for (const term of terms) {
        const tf = doc.counts.get(term) ?? 0;
        if (tf === 0) continue;
        const df = documentFrequency.get(term) ?? 0;
        const idf = Math.log(1 + (documents.length - df + 0.5) / (df + 0.5));
        const norm = 1 - BM25_B + (BM25_B * doc.length) / Math.max(1, averageLength);
        score += idf * ((tf * (BM25_K1 + 1)) / (tf + BM25_K1 * norm));
      }
      if (score === 0) continue;
      if (doc.record.tags.some((tag) => terms.includes(tag.toLowerCase()))) score += 0.5;
      score *= 0.5 + 0.5 * recencyFactor(doc.record.updatedAt ?? doc.record.createdAt, now);
      if (score > 0) lexicalHits.push({ record: doc.record, score });
    }
    lexicalHits.sort((a, b) => b.score - a.score || timestamp(b.record) - timestamp(a.record));

    let vectorHits: Array<{ record: MemoryRecord; score: number }> = [];
    if (this.embedding) {
      try {
        const vectors = await this.embedding.embed([
          query,
          ...documents.map((doc) => `${doc.record.text} ${doc.record.tags.join(" ")}`),
        ]);
        const queryVector = vectors[0]!;
        vectorHits = documents
          .map((doc, index) => ({
            record: doc.record,
            score: cosineSimilarity(queryVector, vectors[index + 1]!),
          }))
          .filter((hit) => hit.score >= MIN_VECTOR_COSINE)
          .sort((a, b) => b.score - a.score || timestamp(b.record) - timestamp(a.record));
      } catch {
        // A failing embedding backend must not break memory search.
        vectorHits = [];
      }
    }

    // Reciprocal rank fusion keeps lexical and vector evidence comparable.
    const fused = new Map<string, number>();
    const fuse = (list: Array<{ record: MemoryRecord }>): void => {
      list.forEach((hit, rank) => {
        fused.set(hit.record.id, (fused.get(hit.record.id) ?? 0) + 1 / (RRF_K + rank + 1));
      });
    };
    fuse(lexicalHits);
    fuse(vectorHits);
    const byId = new Map(scoped.map((record) => [record.id, record]));
    const hits: MemoryHit[] = [...fused.entries()]
      .map(([id, score]) => ({ ...byId.get(id)!, score: Math.round(score * 10000) / 10000 }))
      .sort((a, b) => b.score - a.score || timestamp(b) - timestamp(a));
    return hits.slice(0, Math.max(1, Math.min(50, options.limit ?? 5)));
  }
}

export { tokenize };

function timestamp(record: MemoryRecord): number {
  return Date.parse(record.updatedAt ?? record.createdAt) || 0;
}

function isNearDuplicate(left: string, right: string): boolean {
  const a = tokenize(left);
  const b = tokenize(right);
  const setA = new Set(a);
  const setB = new Set(b);
  if (setA.size === 0 || setB.size === 0) return left.trim() === right.trim();
  if (a.join(" ") === b.join(" ")) return true;
  let shared = 0;
  for (const token of setA) if (setB.has(token)) shared += 1;
  const union = setA.size + setB.size - shared;
  return shared / union >= DEDUPE_JACCARD;
}

function recencyFactor(iso: string, now: number): number {
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return 0.5;
  const days = Math.max(0, now - time) / 86_400_000;
  return Math.pow(0.5, days / RECENCY_HALF_LIFE_DAYS);
}

function normalizeTags(tags: string[]): string[] {
  const unique = [...new Set(tags.map((tag) => tag.trim().toLowerCase()).filter(Boolean))];
  if (unique.length > MAX_TAGS) throw new Error(`at most ${MAX_TAGS} tags are supported`);
  return unique;
}

function isRecord(value: Partial<MemoryRecord>): value is MemoryRecord {
  return (
    typeof value.id === "string" &&
    typeof value.text === "string" &&
    Array.isArray(value.tags) &&
    (value.workspace === null || typeof value.workspace === "string") &&
    typeof value.createdAt === "string"
  );
}

function newMemoryId(): string {
  return `mem-${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;
}
