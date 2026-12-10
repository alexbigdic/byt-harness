import assert from "node:assert/strict";
import test from "node:test";
import { parseArgs } from "../src/args.js";

test("parses values and booleans", () => {
  assert.deepEqual(parseArgs(["--name", "demo", "--verbose"]), { name: "demo", verbose: true });
  assert.deepEqual(parseArgs(["--count", "3"]), { count: "3" });
});
