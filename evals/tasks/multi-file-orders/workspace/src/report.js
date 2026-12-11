export function summarize(orders) {
  const result = { count: orders.length, paid: 0, revenue: 0 };
  for (const order of orders) {
    if (order.status === "complete") {
      result.paid += 1;
      result.revenue += order.total;
    }
  }
  return result;
}
