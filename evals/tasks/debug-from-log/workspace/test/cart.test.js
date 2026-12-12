import assert from "node:assert/strict";
import test from "node:test";
import { receipt } from "../src/index.js";

test("receipt computes money with tax", () => {
  const r = receipt([{ price: 10, qty: 2 }], 0.1);
  assert.equal(r.subtotal, "$20.00");
  assert.equal(r.tax, "$2.00");
  assert.equal(r.total, "$22.00");
});

test("receipt code zero-pads item count", () => {
  assert.equal(receipt([{ price: 1, qty: 1 }]).code, "R-01");
});
