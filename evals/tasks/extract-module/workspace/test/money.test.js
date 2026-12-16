import assert from "node:assert/strict";
import test from "node:test";
import { formatMoney as fromInvoice, lineItem } from "../src/invoice.js";
import { formatMoney as fromReceipt, receipt } from "../src/receipt.js";
import { formatMoney as fromReport, summarize } from "../src/report.js";

test("every module formats money the same way", () => {
  for (const cents of [0, 5, 99, 100, 1999, 123456]) {
    assert.equal(fromInvoice(cents), fromReport(cents));
    assert.equal(fromReceipt(cents), fromReport(cents));
  }
  assert.equal(fromReport(1999), "$19.99");
});

test("callers keep working", () => {
  assert.equal(summarize([{ cents: 100 }, { cents: 250 }]), "Total: $3.50");
  assert.equal(lineItem("Widget", 1234), "Widget: $12.34");
  assert.equal(
    receipt([{ name: "A", cents: 50 }, { name: "B", cents: 200 }]),
    "A $0.50\nB $2.00",
  );
});
