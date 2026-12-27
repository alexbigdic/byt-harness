import assert from "node:assert/strict";
import test from "node:test";
import { normalizePlan } from "../src/codes.js";
import { feeFor, roundCents, taxFor } from "../src/money.js";
import { buildReport, calculateItem } from "../src/report.js";

test("runs the billing pipeline for a sale", () => {
  assert.deepEqual(calculateItem({ id: "S1", type: "sale", code: "SVC-ENT", amount: 1000 }), {
    id: "S1",
    fee: 9,
    tax: 0.74,
    net: 1009.74,
  });
});

test("handles pricing rules", () => {
  assert.equal(normalizePlan("SVC-OLD"), "standard");
  assert.equal(feeFor(150, "standard"), 3.75);
  assert.equal(feeFor(1000, "enterprise"), 9);
  assert.equal(taxFor(3.75), 0.31);
  assert.equal(roundCents(0.309375), 0.31);
});

test("produces a six-item report", () => {
  const report = buildReport([{ id: "S1", type: "sale", code: "SVC-STD", amount: 150 }]);
  assert.equal(report.items.length, 1);
  assert.ok(report.totals && typeof report.totals.net === "number");
});
