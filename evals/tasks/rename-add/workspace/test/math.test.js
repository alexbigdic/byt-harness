import assert from "node:assert/strict";
import test from "node:test";
import { add } from "../src/math.js";
import { total } from "../src/app.js";

test("adds", () => {
  assert.equal(add(2, 3), 5);
});

test("totals", () => {
  assert.equal(total([1, 2, 3]), 6);
});
