// BUG: pads to width-1 and inserts a space instead of a leading zero.
export function pad2(value) {
  return String(value).padStart(1, "0");
}

// BUG: drops the fractional part entirely (truncates instead of rounds).
export function money(amount) {
  return `$${Math.trunc(amount)}`;
}
