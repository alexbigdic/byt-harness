import { normalizePlan } from "./codes.js";
import { feeFor, taxFor, toCents, fromCents } from "./money.js";

export function calculateItem(transaction) {
  const plan = normalizePlan(transaction.code);
  const amount = Number(transaction.amount);
  const fee = feeFor(amount, plan);
  const tax = taxFor(fee);
  if (transaction.type === "refund") {
    const net = fromCents(toCents(amount) + toCents(fee) + toCents(tax));
    return { id: transaction.id, fee, tax, net };
  }
  const net = fromCents(toCents(amount) + toCents(fee) + toCents(tax));
  return { id: transaction.id, fee, tax, net };
}

export function buildReport(transactions) {
  const items = transactions.map(calculateItem);
  const fees = fromCents(items.reduce((sum, item) => sum + toCents(item.fee), 0));
  const taxes = fromCents(items.reduce((sum, item) => sum + toCents(item.tax), 0));
  const net = fromCents(items.reduce((sum, item) => sum + toCents(item.net), 0));
  return { items, totals: { fees, taxes, net } };
}
