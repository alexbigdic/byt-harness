import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import {
  cosineSimilarity,
  createEmbeddingProvider,
  HashedEmbeddingProvider,
  hashedEmbedding,
  RemoteEmbeddingProvider,
} from "./embedding.js";

test("hashed embeddings are normalized and preserve character similarity", () => {
  const vector = hashedEmbedding("deployment pipeline");
  const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
  assert.ok(Math.abs(norm - 1) < 1e-9);
  const again = hashedEmbedding("deployment pipeline");
  assert.equal(again.length, vector.length);
  assert.ok(again.every((value, index) => Math.abs(value - vector[index]!) < 1e-12));

  const typo = cosineSimilarity(vector, hashedEmbedding("deploymnt pipeline"));
  const unrelated = cosineSimilarity(vector, hashedEmbedding("lunch menu options"));
  assert.ok(typo > unrelated, `typo ${typo} should beat unrelated ${unrelated}`);
  assert.ok(typo > 0.5);
  assert.equal(cosineSimilarity([], []), 0);
  assert.equal(cosineSimilarity([1, 0], [0, 1]), 0);
  assert.ok(Math.abs(cosineSimilarity([1, 2], [1, 2]) - 1) < 1e-9);
});

test("hashed provider embeds every input", async () => {
  const provider = new HashedEmbeddingProvider(64);
  const vectors = await provider.embed(["alpha", "beta"]);
  assert.equal(vectors.length, 2);
  assert.equal(vectors[0]!.length, 64);
  assert.equal(provider.name, "hashed-ngrams");
});

test("remote embeddings follow the OpenAI wire format", async () => {
  const requests: Array<Record<string, unknown>> = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
        input: string[];
      };
      requests.push(body as unknown as Record<string, unknown>);
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          data: body.input.map((_text, index) => ({ index, embedding: [index + 1, 0.5] })),
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  try {
    const provider = new RemoteEmbeddingProvider({
      baseUrl: `http://127.0.0.1:${port}/v1`,
      model: "embed-small",
      apiKey: "secret",
      batchSize: 2,
    });
    const vectors = await provider.embed(["a", "b", "c"]);
    assert.deepEqual(vectors, [[1, 0.5], [2, 0.5], [1, 0.5]]);
    assert.equal(requests.length, 2);
    assert.deepEqual(requests[0]!.input, ["a", "b"]);
    assert.equal(requests[0]!.model, "embed-small");
    assert.equal(provider.name, "remote:embed-small");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("remote embeddings surface bad responses", async () => {
  const failing = new RemoteEmbeddingProvider({
    baseUrl: "http://example.test/v1",
    model: "m",
    fetchImpl: async () => new Response("nope", { status: 500 }),
  });
  await assert.rejects(() => failing.embed(["x"]), /HTTP 500/);

  const wrongSize = new RemoteEmbeddingProvider({
    baseUrl: "http://example.test/v1",
    model: "m",
    fetchImpl: async () =>
      new Response(JSON.stringify({ data: [] }), { status: 200 }),
  });
  await assert.rejects(() => wrongSize.embed(["x"]), /wrong size/);

  const badVector = new RemoteEmbeddingProvider({
    baseUrl: "http://example.test/v1",
    model: "m",
    fetchImpl: async () =>
      new Response(JSON.stringify({ data: [{ embedding: ["nope"] }] }), { status: 200 }),
  });
  await assert.rejects(() => badVector.embed(["x"]), /non-numeric/);
});

test("createEmbeddingProvider uses remote only when fully configured", () => {
  assert.ok(createEmbeddingProvider({}) instanceof HashedEmbeddingProvider);
  assert.ok(createEmbeddingProvider({ BYT_EMBEDDINGS_BASE_URL: "http://x/v1" }) instanceof HashedEmbeddingProvider);
  assert.ok(
    createEmbeddingProvider({
      BYT_EMBEDDINGS_BASE_URL: "http://x/v1",
      BYT_EMBEDDINGS_MODEL: "m",
    }) instanceof RemoteEmbeddingProvider,
  );
});
