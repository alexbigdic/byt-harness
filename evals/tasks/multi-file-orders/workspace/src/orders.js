import { orderTotal } from "./pricing.js";

export function createOrder(id) {
  return { id, items: [], status: "open", total: 0 };
}

export function addItem(order, item) {
  if (order.status !== "open") throw new Error("order is not open");
  if (!Number.isInteger(item.qty) || item.qty <= 0) throw new Error("invalid qty");
  order.items.push({ ...item });
  return order;
}

export function checkout(order, stock, { discountPercent = 0, taxRate = 0 } = {}) {
  if (order.status !== "open") throw new Error("order is not open");
  order.status = "complete";
  order.total = orderTotal(order.items, discountPercent, taxRate);
  return order;
}
