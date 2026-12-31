import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

test("basic add and list exchange", () => {
  const result = spawnSync(process.execPath, ["src/repl.js"], {
    input: "add apples 2\nlist\nquit\n",
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "OK add apples 2\nLIST apples=2\n");
});
