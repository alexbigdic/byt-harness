import assert from "node:assert/strict";
import test from "node:test";
import { applyDiscount, formatMoney } from "../src/pricing.js";

test("formatMoney renders supported currencies without separators", () => {
  assert.equal(formatMoney(1234, "USD"), "$12.34");
  assert.equal(formatMoney(1234, "EUR"), "€12.34");
  assert.equal(formatMoney(1234, "JPY"), "¥1234");
});

test("applyDiscount uses whole percentages with a 25% cap and half-up cents", () => {
  assert.equal(applyDiscount(1000, 25), 750);
  assert.equal(applyDiscount(1000, 50), 750);
  assert.equal(applyDiscount(1999, 15), 1699);
});
