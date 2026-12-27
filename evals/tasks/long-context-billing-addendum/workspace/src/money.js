export function toCents(amount) {
  return Math.round(Number(amount) * 100);
}

export function fromCents(cents) {
  return Number((Number(cents) / 100).toFixed(2));
}

export function roundCents(value) {
  return Math.floor(Number(value) * 100) / 100;
}

export function feeFor(amount, plan) {
  const cents = toCents(amount);
  const table = {
    standard: { rate: 0.03, cap: 500 },
    enterprise: { rate: 0.02, cap: 1000 },
  };
  const rule = table[plan] || table.standard;
  return fromCents(Math.min(Math.round(cents * rule.rate), rule.cap));
}

export function taxFor(fee) {
  return roundCents(fee * 0.0825);
}
