import { toCents } from "./money.js";

export function lineTotal(item) {
  return toCents(item.price) * item.qty;
}

export function discount(cents, percent = 0) {
  return Math.round(cents * percent);
}

export function tax(cents, percent = 0) {
  return Math.round((cents * percent) / 100);
}

export function orderTotal(lines, discountPercent = 0, taxRate = 0) {
  const subtotal = lines.reduce((sum, line) => sum + lineTotal(line), 0);
  const taxable = subtotal - discount(subtotal, discountPercent);
  return taxable;
}
