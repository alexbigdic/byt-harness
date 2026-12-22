import assert from "node:assert/strict";
import { test } from "node:test";
import { costOf, formatCost, parsePricing, priceForModel } from "./pricing.js";

test("validates pricing tables", () => {
  assert.equal(parsePricing(undefined), undefined);
  assert.deepEqual(parsePricing({ "gpt-5": { input: 1.25, output: 10 } }), {
    "gpt-5": { input: 1.25, output: 10 },
  });
  assert.throws(() => parsePricing([]), /must be an object/);
  assert.throws(() => parsePricing({ m: { input: -1, output: 1 } }), /input/);
  assert.throws(() => parsePricing({ m: { input: 1, output: "2" } }), /output/);
  assert.throws(() => parsePricing({ "": { input: 1, output: 1 } }), /model names/);
});

test("matches exact models first, then the longest prefix", () => {
  const table = { "gpt-5": { input: 1, output: 2 }, "gpt-5.1": { input: 3, output: 4 } };
  assert.deepEqual(priceForModel(table, "gpt-5.1"), { input: 3, output: 4 });
  assert.deepEqual(priceForModel(table, "gpt-5.1-codex"), { input: 3, output: 4 });
  assert.deepEqual(priceForModel(table, "gpt-5-mini"), { input: 1, output: 2 });
  assert.equal(priceForModel(table, "claude-x"), undefined);
  assert.equal(priceForModel(undefined, "gpt-5"), undefined);
});

test("computes and formats costs per million tokens", () => {
  const table = { m: { input: 3, output: 15 } };
  const usage = { promptTokens: 200_000, completionTokens: 50_000, totalTokens: 250_000 };
  assert.equal(costOf(usage, "m", table), 1.35);
  assert.equal(costOf(usage, "unknown", table), undefined);
  assert.equal(costOf(null, "m", table), undefined);
  assert.equal(formatCost(1.35), "$1.35");
  assert.equal(formatCost(0.0123), "$0.0123");
  assert.equal(formatCost(0.00005), "<$0.0001");
  assert.equal(formatCost(0), "$0");
  assert.equal(formatCost(undefined), "");
});
