import assert from "node:assert/strict";
import test from "node:test";
import { parseLog, peakMinute, topCode } from "../src/analyze.js";

test("counts ERROR and FATAL per minute", () => {
  const { counts } = parseLog(
    "2026-03-01T10:01:00Z level=ERROR code=E1\n" +
      "2026-03-01T10:01:05Z level=FATAL code=E2\n" +
      "2026-03-01T10:02:00Z level=INFO code=OK\n",
  );
  assert.equal(counts.get("2026-03-01T10:01"), 2);
  assert.equal(counts.get("2026-03-01T10:02"), undefined);
});

test("peakMinute breaks ties by the earliest minute", () => {
  const counts = new Map([
    ["2026-03-01T10:03", 10],
    ["2026-03-01T10:01", 10],
    ["2026-03-01T10:02", 4],
  ]);
  assert.deepEqual(peakMinute(counts), { minute: "2026-03-01T10:01", count: 10 });
});

test("topCode breaks ties by the alphabetically smallest code", () => {
  const codes = new Map([
    ["E9", 3],
    ["E2", 3],
    ["E5", 1],
  ]);
  assert.deepEqual(topCode(codes), { code: "E2", count: 3 });
});
