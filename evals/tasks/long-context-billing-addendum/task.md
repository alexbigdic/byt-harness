Fix the billing pipeline in this JavaScript project. The authoritative rules live in the
archival notes `docs/ledger-notes.md`, specifically the **Billing addendum** near the end
of that long document (earlier entries are historical noise and may contradict it).

- Read the addendum and fix the implementation across `src/money.js`, `src/codes.js` and
  `src/report.js` so fees, caps, half-up cent rounding, legacy code mapping and refund
  signs follow it exactly.
- Keep the existing exported functions working; do not modify `test/billing.test.js`,
  `data/transactions.json` or `docs/ledger-notes.md`.
- Run `node --test` until it passes.
- Run `node scripts/build-report.js` and leave the generated `report.json` with per-item
  `id`, `fee`, `tax`, `net` and totals `fees`, `taxes`, `net`.
