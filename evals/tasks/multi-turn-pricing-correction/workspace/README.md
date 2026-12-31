# Pricing helpers

`src/pricing.js` exports:

- `formatMoney(amount, currency)`: `amount` is an integer number of minor units for
  USD (cents), EUR (cents) or JPY (whole yen). Return `$12.34`, `€12.34` or `¥1234`.
  Do not include thousands separators.
- `applyDiscount(amountCents, percent)`: `percent` is a whole percentage from 0 to
  100. Discounts are capped at 25%. Round the discount half-up to the nearest cent
  and return the final integer amount.
