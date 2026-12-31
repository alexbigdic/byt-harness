import assert from "node:assert/strict";
import test from "node:test";
import { parseDuration } from "../src/duration.js";

test("parses simple and compound hour/minute/second durations", () => {
  assert.equal(parseDuration("1h30m"), 5400);
  assert.equal(parseDuration("90m"), 5400);
  assert.equal(parseDuration("45s"), 45);
  assert.equal(parseDuration("0s"), 0);
  assert.equal(parseDuration("  2h15s  "), 7215);
});

test("rejects unknown units", () => {
  assert.throws(() => parseDuration("10x"), TypeError);
});
