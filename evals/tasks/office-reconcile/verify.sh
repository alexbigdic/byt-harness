set -e
test -f revenue.json
node - <<'NODE'
const assert = require("node:assert/strict");
const fs = require("node:fs");
const got = JSON.parse(fs.readFileSync("revenue.json", "utf8"));
const expected = {
  total: 210,
  regions: { East: 30, North: 120, South: 60 },
};
assert.deepStrictEqual(got, expected);
console.log("revenue reconciliation passed");
NODE
