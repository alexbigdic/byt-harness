set -e
node --test
test -f report.json
node --input-type=module -e '
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const report = JSON.parse(await readFile("report.json", "utf8"));
assert.deepEqual(report.items, [
  { id: "T-1001", fee: 3.75, tax: 0.31, net: 154.06 },
  { id: "T-1002", fee: 9, tax: 0.74, net: 1009.74 },
  { id: "T-1003", fee: -2.5, tax: -0.21, net: -102.71 },
  { id: "T-1004", fee: 4, tax: 0.33, net: 504.33 },
  { id: "T-1005", fee: 3, tax: 0.25, net: 203.25 },
  { id: "T-1006", fee: -9, tax: -0.74, net: -609.74 }
]);
assert.deepEqual(report.totals, { fees: 8.25, taxes: 0.68, net: 1158.93 });
'
