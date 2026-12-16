export function formatMoney(cents) {
  return "$" + (cents / 100).toFixed(2);
}

export function receipt(rows) {
  return rows.map((row) => `${row.name} ${formatMoney(row.cents)}`).join("\n");
}
