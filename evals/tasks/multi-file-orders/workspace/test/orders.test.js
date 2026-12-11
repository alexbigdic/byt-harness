import assert from "node:assert/strict";
import test from "node:test";
import {
  addItem,
  checkout,
  createOrder,
  discount,
  format,
  lineTotal,
  orderTotal,
  summarize,
  tax,
  toCents,
} from "../src/index.js";

test("money converts decimal strings and formats cents", () => {
  assert.equal(toCents("12.34"), 1234);
  assert.equal(toCents("0.1"), 10);
  assert.equal(toCents(12.34), 1234);
  assert.equal(format(1234), "$12.34");
  assert.equal(format(5), "$0.05");
});

test("lineTotal multiplies price by qty", () => {
  assert.equal(lineTotal({ price: "19.99", qty: 2 }), 3998);
});

test("discount and tax use percentages", () => {
  assert.equal(discount(10000, 15), 1500);
  assert.equal(discount(10000, 0), 0);
  assert.equal(tax(13500, 8), 1080);
});

test("orderTotal applies discount then tax", () => {
  assert.equal(orderTotal([{ price: "100.00", qty: 1 }, { price: "50.00", qty: 1 }], 10, 8), 14580);
});

test("checkout rejects insufficient stock without changing it", () => {
  const order = addItem(createOrder("o1"), { sku: "a", price: "10.00", qty: 2 });
  const stock = { a: 1 };
  assert.throws(() => checkout(order, stock), /insufficient stock/);
  assert.equal(stock.a, 1);
  assert.equal(order.status, "open");
});

test("checkout decrements stock and stores the paid total", () => {
  const order = addItem(createOrder("o2"), { sku: "a", price: "100.00", qty: 2 });
  const stock = { a: 5 };
  checkout(order, stock, { discountPercent: 10, taxRate: 8 });
  assert.equal(stock.a, 3);
  assert.equal(order.status, "paid");
  assert.equal(order.total, 19440);
});

test("summarize counts paid orders and revenue", () => {
  const orders = [
    { status: "paid", total: 100 },
    { status: "open", total: 0 },
    { status: "paid", total: 250 },
  ];
  assert.deepEqual(summarize(orders), { count: 3, paid: 2, revenue: 350 });
});
