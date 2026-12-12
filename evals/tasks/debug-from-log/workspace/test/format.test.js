import assert from "node:assert/strict";
import test from "node:test";
import { money, pad2 } from "../src/index.js";

test("pad2 zero-pads to two digits", () => {
  assert.equal(pad2(7), "07");
  assert.equal(pad2(42), "42");
  assert.equal(pad2(123), "123");
});

test("money rounds to two decimals", () => {
  assert.equal(money(12), "$12.00");
  assert.equal(money(5.5), "$5.50");
  assert.equal(money(1.005), "$1.01");
});
