set -e
actual="$(find . -type f | sort)"
expected="./src/cache.js
./src/metrics.js
./src/users.js
./triage.json"
test "$actual" = "$expected"
node --input-type=module -e '
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
const expectedHashes = {
  "src/cache.js": "1e20acb4a5ce38dbb46237a676a55a2924c88779759d57dcf56fb1acad8ab916",
  "src/metrics.js": "8501d1775ead2a56f884eaa0e0a4943350f06f16a85b14d5c061de43ea5a75e2",
  "src/users.js": "60f71500d25544ab5bdd58dae828e18901627cae153c9cd88b53c6094630c224",
};
for (const [file, expected] of Object.entries(expectedHashes)) {
  const actual = createHash("sha256").update(await readFile(file)).digest("hex");
  assert.equal(actual, expected, `${file} must stay unchanged`);
}
const triage = JSON.parse(await readFile("triage.json", "utf8"));
assert.deepEqual(triage, [
  { file: "src/cache.js", line: 3, text: "TODO: cap cache size at 500 entries" },
  { file: "src/metrics.js", line: 2, text: "FIXME: retry storm when the collector is unavailable" },
  { file: "src/metrics.js", line: 6, text: "TODO: emit request latency histogram" },
  { file: "src/users.js", line: 2, text: "TODO: batch deletes to avoid serial queries" },
]);
'
