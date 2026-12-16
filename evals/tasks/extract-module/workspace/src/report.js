export function formatMoney(cents) {
  return "$" + (cents / 100).toFixed(2);
}

export function summarize(rows) {
  const total = rows.reduce((sum, row) => sum + row.cents, 0);
  return `Total: ${formatMoney(total)}`;
}
