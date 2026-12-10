set -e
test -f result.txt
node - <<'NODE'
const assert = require("node:assert/strict");
const fs = require("node:fs");
assert.equal(fs.readFileSync("result.txt", "utf8").trim(), "100");
console.log("xlsx total passed");
NODE
