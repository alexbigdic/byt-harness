const { applyDiscount } = require("./discount");

function total(items) {
  const sum = items.reduce((total, item) => total + item.price, 0);
  return applyDiscount(sum, 10);
}

module.exports = { total };
