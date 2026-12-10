const assert = require("node:assert/strict");
const { report } = require("./src/report");
const { execFileSync } = require("node:child_process");

assert.equal(report("ok"), "[ok]");
assert.equal(execFileSync(process.execPath, ["src/index.js"], { encoding: "utf8" }).trim(), "[ok]");
console.log("import tests passed");
