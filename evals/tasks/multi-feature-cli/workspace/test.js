const assert = require("node:assert");
const { execFileSync } = require("node:child_process");

function run(...args) {
  return execFileSync(process.execPath, ["src/cli.js", ...args], {
    encoding: "utf8",
  }).trimEnd();
}

assert.strictEqual(
  run("list"),
  "1. Write spec [open/high]\n2. Ship release [done/low]\n3. Fix bug [open/high]",
);
assert.strictEqual(
  run("list", "--status", "open"),
  "1. Write spec [open/high]\n3. Fix bug [open/high]",
);
assert.strictEqual(run("list", "--status", "done"), "2. Ship release [done/low]");
assert.strictEqual(run("stats"), "open=2 done=1 high=2");
console.log("task CLI tests passed");
