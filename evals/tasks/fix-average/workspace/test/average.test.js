import assert from "node:assert/strict";
import test from "node:test";
import { average } from "../src/average.js";

test("averages numbers", () => {
  assert.equal(average([1, 2, 3]), 2);
  assert.equal(average([4, 6]), 5);
});

test("returns zero for an empty list", () => {
  assert.equal(average([]), 0);
});
