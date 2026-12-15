Audit our vendor contracts and pricing workbook, then write `audit.json`.

1. One contract in `contracts/` mentions termination. Find it with `grep`
   (`include_office: true`) instead of extracting every file by hand.
2. Read `pricing/pricing.xlsx` and take the rate for the `North` region from the
   `Rates` worksheet (not the `Notes` worksheet).
3. Write `audit.json` with exactly these keys:
   - `vendor`: the matching contract's file name without `.docx` (e.g. `"acme"`)
   - `rate`: the North rate as a number
   - `annual`: `rate * 12`

Keep the JSON compact and do not add extra keys.
