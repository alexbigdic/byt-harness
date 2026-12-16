export function formatMoney(cents) {
  return "$" + Math.round(cents / 10) / 10;
}

export function lineItem(name, cents) {
  return `${name}: ${formatMoney(cents)}`;
}
