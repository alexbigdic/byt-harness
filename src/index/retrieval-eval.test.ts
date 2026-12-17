import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { DocumentIndex } from "./document-index.js";

const ROOT = fileURLToPath(new URL("../../evals/retrieval", import.meta.url));

interface Case {
  query: string;
  expected: string;
}

test("retrieval eval meets recall@3 and MRR thresholds", async () => {
  const cases = JSON.parse(await readFile(join(ROOT, "queries.json"), "utf8")) as Case[];
  const index = new DocumentIndex({ root: join(ROOT, "corpus") });
  const known = new Set((await index.build()).map((chunk) => chunk.path));
  for (const item of cases) {
    assert.ok(known.has(item.expected), `fixture is missing ${item.expected}`);
  }

  const ranks: number[] = [];
  for (const item of cases) {
    const hits = await index.search(item.query, { limit: 5 });
    const rank = hits.findIndex((hit) => hit.path === item.expected);
    ranks.push(rank);
  }
  const total = ranks.length;
  const recallAt3 = ranks.filter((rank) => rank >= 0 && rank < 3).length / total;
  const mrr =
    ranks.reduce((sum, rank) => sum + (rank >= 0 ? 1 / (rank + 1) : 0), 0) / total;

  assert.ok(recallAt3 >= 0.9, `recall@3 was ${recallAt3.toFixed(3)} (want >= 0.9)`);
  assert.ok(mrr >= 0.75, `MRR was ${mrr.toFixed(3)} (want >= 0.75)`);
});
