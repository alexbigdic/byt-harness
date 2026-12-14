import assert from "node:assert/strict";
import test from "node:test";
import { loadRows, netByRegion, parseCsv } from "../scripts/report.js";

test("parses a csv line", () => {
  assert.deepEqual(parseCsv("North,1200,100"), [
    { region: "North", amount: 1200, refunded: 100 },
  ]);
});

test("nets refunds per region", () => {
  assert.deepEqual(
    netByRegion([
      { region: "North", amount: 1200, refunded: 100 },
      { region: "North", amount: 900, refunded: 0 },
    ]),
    { North: 2000 },
  );
});

test("loads both quarters", () => {
  assert.equal(loadRows(["data/q1.csv", "data/q2.csv"]).length, 6);
});
