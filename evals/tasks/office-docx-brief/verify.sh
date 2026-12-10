set -e
test -f brief.md
node - <<'NODE'
const assert = require("node:assert/strict");
const fs = require("node:fs");
const text = fs.readFileSync("brief.md", "utf8").trim();
assert.equal(text, "Project Atlas launches on 2026-01-15. Budget: $42,000.");
console.log("docx brief passed");
NODE
