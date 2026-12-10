set -e
test -f outline.md
node - <<'NODE'
const assert = require("node:assert/strict");
const fs = require("node:fs");
const lines = fs.readFileSync("outline.md", "utf8").trim().split(/\r?\n/).map((line) => line.trim());
assert.deepEqual(lines, ["Roadmap", "Q1 launch", "Hiring"]);
console.log("pptx outline passed");
NODE
