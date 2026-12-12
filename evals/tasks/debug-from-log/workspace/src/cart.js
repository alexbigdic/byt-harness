import { money, pad2 } from "./format.js";

export function receipt(lines, taxRate = 0) {
  const subtotal = lines.reduce((sum, item) => sum + item.price * item.qty, 0);
  const tax = subtotal * taxRate;
  const total = subtotal + tax;
  return {
    subtotal: money(subtotal),
    tax: money(tax),
    total: money(total),
    code: `R-${pad2(lines.length)}`,
  };
}
