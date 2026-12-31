set -e
node --test
node --input-type=module -e '
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { formatDuration, parseDuration } from "./src/duration.js";
assert.equal(parseDuration("1d2h3m4s"), 93784);
assert.equal(parseDuration("2d"), 172800);
assert.equal(parseDuration("1h0m"), 3600);
assert.equal(parseDuration("90m"), 5400);
assert.equal(parseDuration("0s"), 0);
assert.equal(parseDuration(" 1d "), 86400);
for (const invalid of ["", "1h1h", "1m2h", "1d1h2d", "1.5h", "-1h", "h", "1h 30m", "10x", "1h30"]) {
  assert.throws(() => parseDuration(invalid), TypeError, JSON.stringify(invalid));
}
assert.equal(formatDuration(93784), "1d2h3m4s");
assert.equal(formatDuration(90061), "1d1h1m1s");
assert.equal(formatDuration(3600), "1h");
assert.equal(formatDuration(60), "1m");
assert.equal(formatDuration(0), "0s");
for (const invalid of [-1, 1.5, Number.NaN, "60"]) {
  assert.throws(() => formatDuration(invalid), TypeError, String(invalid));
}
const readme = await readFile("README.md", "utf8");
assert.match(readme, /formatDuration/);
assert.match(readme, /1d/);
const tests = await readFile("test/duration.test.js", "utf8");
assert.match(tests, /1d/);
assert.match(tests, /formatDuration/);
'
