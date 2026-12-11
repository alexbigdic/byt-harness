export function toCents(value) {
  const number = typeof value === "string" ? Number(value) : value;
  if (typeof number !== "number" || !Number.isFinite(number)) throw new Error("invalid money");
  return Math.round(number * 100);
}

export function format(cents) {
  if (!Number.isInteger(cents)) throw new Error("cents must be an integer");
  return `$${(cents / 10).toFixed(2)}`;
}
