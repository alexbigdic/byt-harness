Fix the failing JavaScript tests in this project.

The cart total must multiply each item's `price` by its `qty`, then apply an optional
percentage discount. `src/discount.js` also has a percentage bug.

- `total(items, discountPercent = 0)` returns the discounted total.
- A 20% discount on 100 should return 80.
- Do not change `test.js`.

Run `npm test` and make it pass.
