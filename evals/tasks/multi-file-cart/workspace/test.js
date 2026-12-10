const assert = require("node:assert/strict");
const { total } = require("./src/cart");

assert.equal(total([{ price: 10, qty: 2 }, { price: 5, qty: 1 }]), 25);
assert.equal(total([{ price: 100, qty: 1 }], 20), 80);
assert.equal(total([], 10), 0);
console.log("cart tests passed");
