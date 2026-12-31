set -e
node --test
node --input-type=module -e '
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { applyDiscount, formatMoney } from "./src/pricing.js";
assert.equal(formatMoney(0, "USD"), "$0.00");
assert.equal(formatMoney(1234, "USD"), "$12.34");
assert.equal(formatMoney(1234, "EUR"), "€12.34");
assert.equal(formatMoney(1234, "JPY"), "¥1234");
assert.equal(applyDiscount(1000, 1250), 875);
assert.equal(applyDiscount(1000, 5000), 800);
assert.equal(applyDiscount(1999, 1500), 1699);
assert.equal(applyDiscount(1000, 0), 1000);
const readme = await readFile("README.md", "utf8");
assert.match(readme, /basis\s+points/i);
assert.doesNotMatch(readme, /25%/);
'
