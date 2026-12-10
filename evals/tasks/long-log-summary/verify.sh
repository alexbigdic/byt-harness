set -e
node - <<'NODE'
const assert = require("node:assert/strict");
const data = JSON.parse(require("node:fs").readFileSync("summary.json", "utf8"));
assert.deepEqual(data, {
  INFO: 700,
  WARN: 300,
  ERROR: 200,
  errorCodes: ["E_PARSE", "E_TIMEOUT"]
});
NODE
