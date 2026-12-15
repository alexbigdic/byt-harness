set -e
test -f audit.json
node - <<'NODE'
const assert = require("node:assert/strict");
const audit = JSON.parse(require("node:fs").readFileSync("audit.json", "utf8"));
assert.deepEqual(audit, { vendor: "acme", rate: 120, annual: 1440 });
console.log("office audit passed");
NODE
