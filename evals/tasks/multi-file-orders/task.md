Fix the failing JavaScript order pipeline. It is split across `src/money.js`,
`src/pricing.js`, `src/orders.js`, `src/report.js`, and `src/index.js`.

Required behavior:
- Money is stored in integer cents. `toCents` accepts a number or decimal string;
  `format(cents)` returns `$12.34` style output.
- `lineTotal(item)` = price in cents × qty.
- `discount(cents, percent)` and `tax(cents, percent)` treat percent as a percentage
  (15 means 15%), rounding tax to the nearest cent.
- `orderTotal(lines, discountPercent, taxRate)` applies discount first, then tax.
- `checkout(order, stock, options)` must reject insufficient stock without changing it,
  decrement stock, set status to `paid`, and store the final total.
- `summarize(orders)` counts paid orders and sums their totals.

Run `node --test` repeatedly, fix the source files, and leave the tests unchanged.
