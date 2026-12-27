set -e
mkdir -p docs
awk 'BEGIN {
  for (i = 1; i <= 5200; i++) {
    printf "Archive entry %05d | ledger=2025-%02d | reference=AR-%05d | status=reconciled | note=historical reconciliation record retained for audit; it does not describe the current billing schedule or refund policy.\n", i, (i % 12) + 1, i;
  }
}' > docs/ledger-notes.md
cat >> docs/ledger-notes.md <<'ADDENDUM'

## Billing addendum (authoritative; supersedes every earlier entry)

Effective for this billing cycle, the finance ledger overrides all older archival notes:

1. **Plan codes.** `SVC-STD` maps to `standard`, `SVC-ENT` maps to `enterprise`, and
   `SVC-OLD` is a legacy alias that MUST also map to `standard` (never a separate plan).
   Unknown codes fall back to `standard`.
2. **Fees and caps.** Compute the fee on the absolute transaction amount:
   `standard` charges 2.5% with a cap of $4.00; `enterprise` charges 1.5% with a cap of
   $9.00. Round the fee's cents using half-up rounding.
3. **Tax.** Tax is 8.25% of the fee (not of the transaction amount), rounded half-up to
   the nearest cent.
4. **Refunds.** In `data/transactions.json`, refund rows store their amount as a positive
   number. A refund reverses the amount, fee and tax: report its `fee`, `tax` and `net` as
   negative values, where `net = -amount - fee(positive) - tax(positive)`.
5. **Sales.** For a sale, `net = amount + fee + tax`. `report.json` keeps input order and
   totals are the cent-exact sums of item `fee`, `tax` and `net`.
ADDENDUM
