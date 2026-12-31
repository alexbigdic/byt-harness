Correction from product — this replaces the README rules for `applyDiscount`:

- The second argument is now **basis points**: `1250` means `12.50%`.
- Cap the discount at `20%` (`2000` basis points). Larger values are treated as `2000`.
- For non-negative amounts, round the discount amount half-up to the nearest cent and
  return the final amount as an integer number of minor units.
- `formatMoney` is unchanged.

Update `src/pricing.js`, replace the obsolete whole-percent tests in
`test/pricing.test.js` with cases for the corrected contract, and keep `README.md`
accurate. `node --test` must pass.
