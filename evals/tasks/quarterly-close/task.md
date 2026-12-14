This is a quarterly close: the report script is buggy and the final summary is missing.

1. Fix `scripts/report.js` so `node --test` passes and running `node scripts/report.js`
   loads BOTH quarters (`data/q1.csv` and `data/q2.csv`) and writes `report.json`
   with the net total per region (sales minus refunds).
2. Create `summary.docx` with `write_docx`, one paragraph per region in the form
   `North: 2000`, sorted by region name, using the numbers from `report.json`.

Do not change the CSV data or the tests.
