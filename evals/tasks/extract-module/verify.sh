set -e
node --test
test -f src/shared/money.js
node --input-type=module -e '
import assert from "node:assert/strict";
import { formatMoney as report } from "./src/report.js";
import { formatMoney as invoice } from "./src/invoice.js";
import { formatMoney as receipt } from "./src/receipt.js";
assert.equal(report, invoice);
assert.equal(invoice, receipt);
console.log("all modules share one implementation");
'
remaining=$(grep -rn "function formatMoney" src | grep -v "src/shared/money.js" | wc -l | tr -d ' ')
test "$remaining" = "0"
