import { tokenize } from "./tokens.js";

export interface EmbeddingProvider {
  readonly name: string;
  embed(texts: string[]): Promise<number[][]>;
}

export const HASH_EMBEDDING_DIMENSIONS = 512;

/**
 * Dependency-free feature-hashing embedding. It captures character-level
 * similarity (typos, morphology, CJK substrings) rather than meaning; a real
 * embedding endpoint can be plugged in through RemoteEmbeddingProvider.
 */
export function hashedEmbedding(text: string, dimensions = HASH_EMBEDDING_DIMENSIONS): number[] {
  const vector = new Array<number>(dimensions).fill(0);
  for (const token of tokenize(text)) {
    addFeature(vector, token, 1);
    const chars = [...token];
    for (let i = 0; i + 2 < chars.length; i += 1) {
      addFeature(vector, chars.slice(i, i + 3).join(""), 0.5);
    }
  }
  let norm = 0;
  for (const value of vector) norm += value * value;
  norm = Math.sqrt(norm);
  if (norm === 0) return vector;
  return vector.map((value) => value / norm);
}

function addFeature(vector: number[], feature: string, weight: number): void {
  const hash = fnv1a(feature);
  const index = hash % vector.length;
  const sign = (hash >>> 16) & 1 ? 1 : -1;
  vector[index] = (vector[index] ?? 0) + sign * weight;
}

function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

export function cosineSimilarity(left: number[], right: number[]): number {
  if (left.length !== right.length || left.length === 0) return 0;
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (let i = 0; i < left.length; i += 1) {
    const a = left[i] ?? 0;
    const b = right[i] ?? 0;
    dot += a * b;
    leftNorm += a * a;
    rightNorm += b * b;
  }
  if (leftNorm === 0 || rightNorm === 0) return 0;
  return dot / (Math.sqrt(leftNorm) * Math.sqrt(rightNorm));
}

export class HashedEmbeddingProvider implements EmbeddingProvider {
  readonly name = "hashed-ngrams";

  constructor(readonly dimensions = HASH_EMBEDDING_DIMENSIONS) {}

  async embed(texts: string[]): Promise<number[][]> {
    return texts.map((text) => hashedEmbedding(text, this.dimensions));
  }
}

export interface RemoteEmbeddingOptions {
  baseUrl: string;
  apiKey?: string;
  model: string;
  fetchImpl?: typeof fetch;
  /** Cap on inputs sent in one request (default 64). */
  batchSize?: number;
}

/** OpenAI-compatible /embeddings client for deployments that have one. */
export class RemoteEmbeddingProvider implements EmbeddingProvider {
  readonly name: string;
  private readonly options: RemoteEmbeddingOptions;
  private readonly fetchImpl: typeof fetch;

  constructor(options: RemoteEmbeddingOptions) {
    this.options = options;
    this.name = `remote:${options.model}`;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async embed(texts: string[]): Promise<number[][]> {
    const batchSize = Math.max(1, this.options.batchSize ?? 64);
    const vectors: number[][] = [];
    for (let start = 0; start < texts.length; start += batchSize) {
      const batch = texts.slice(start, start + batchSize);
      const url = `${this.options.baseUrl.replace(/\/+$/, "")}/embeddings`;
      const headers: Record<string, string> = { "content-type": "application/json" };
      if (this.options.apiKey) headers.authorization = `Bearer ${this.options.apiKey}`;
      const response = await this.fetchImpl(url, {
        method: "POST",
        headers,
        body: JSON.stringify({ model: this.options.model, input: batch }),
      });
      if (!response.ok) {
        throw new Error(`embeddings request failed: HTTP ${response.status}`);
      }
      const payload = (await response.json()) as {
        data?: Array<{ embedding?: unknown; index?: unknown }>;
      };
      const rows = payload.data ?? [];
      if (rows.length !== batch.length) throw new Error("embeddings response has the wrong size");
      for (const [offset, row] of rows.entries()) {
        const index = typeof row.index === "number" ? row.index : offset;
        const embedding = row.embedding;
        if (!Array.isArray(embedding) || embedding.some((value) => typeof value !== "number")) {
          throw new Error("embeddings response contains a non-numeric vector");
        }
        vectors[index + start] = embedding as number[];
      }
    }
    return vectors;
  }
}

/** Remote embeddings when configured, otherwise the local hashed provider. */
export function createEmbeddingProvider(
  env: NodeJS.ProcessEnv = process.env,
): EmbeddingProvider {
  const baseUrl = env.BYT_EMBEDDINGS_BASE_URL?.trim();
  const model = env.BYT_EMBEDDINGS_MODEL?.trim();
  if (baseUrl && model) {
    return new RemoteEmbeddingProvider({
      baseUrl,
      model,
      ...(env.BYT_EMBEDDINGS_API_KEY?.trim() ? { apiKey: env.BYT_EMBEDDINGS_API_KEY.trim() } : {}),
    });
  }
  return new HashedEmbeddingProvider();
}
