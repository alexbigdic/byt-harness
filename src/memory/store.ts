import { randomBytes } from "node:crypto";
import { appendFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export interface MemoryRecord {
  id: string;
  text: string;
  tags: string[];
  /** Workspace the memory was saved from, or null for a global memory. */
  workspace: string | null;
  createdAt: string;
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

/** Append-only JSONL memory with lexical (BM25-lite) retrieval. */
export class MemoryStore {
  constructor(readonly path: string = defaultMemoryPath()) {}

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
    const temp = `${this.path}.tmp-${process.pid}-${randomBytes(3).toString("hex")}`;
    await writeFile(temp, records.map((record) => `${JSON.stringify(record)}\n`).join(""), "utf8");
    await rename(temp, this.path);
    return removed!;
  }

  async search(query: string, options: SearchMemoryOptions = {}): Promise<MemoryHit[]> {
    const terms = tokenize(query);
    if (terms.length === 0) return [];
    const records = await this.list();
    const scoped = records.filter(
      (record) =>
        record.workspace === null ||
        options.workspace === undefined ||
        options.workspace === null ||
        record.workspace === options.workspace,
    );
    const documentFrequency = new Map<string, number>();
    for (const record of scoped) {
      const words = new Set(tokenize(`${record.text} ${record.tags.join(" ")}`));
      for (const term of terms) if (words.has(term)) {
        documentFrequency.set(term, (documentFrequency.get(term) ?? 0) + 1);
      }
    }
    const total = Math.max(1, scoped.length);
    const hits: MemoryHit[] = [];
    for (const record of scoped) {
      const words = tokenize(`${record.text} ${record.tags.join(" ")}`);
      const counts = new Map<string, number>();
      for (const word of words) counts.set(word, (counts.get(word) ?? 0) + 1);
      let score = 0;
      for (const term of terms) {
        const count = counts.get(term);
        if (!count) continue;
        const df = documentFrequency.get(term) ?? 1;
        const idf = Math.log(1 + (total - df + 0.5) / (df + 0.5));
        score += idf * ((count * 2.2) / (count + 1.2));
      }
      if (record.tags.some((tag) => terms.includes(tag.toLowerCase()))) score += 1;
      if (score > 0) hits.push({ ...record, score: Math.round(score * 1000) / 1000 });
    }
    hits.sort((a, b) => b.score - a.score || b.createdAt.localeCompare(a.createdAt));
    return hits.slice(0, Math.max(1, Math.min(50, options.limit ?? 5)));
  }
}

/** Lowercase word tokens; keeps non-ASCII words such as Chinese text intact. */
export function tokenize(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}\p{N}_-]+/gu) ?? []).filter(
    (word) => word.length > 1 || /[\p{N}]/u.test(word),
  );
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
