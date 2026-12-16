`formatMoney` is duplicated in `src/report.js`, `src/invoice.js` and `src/receipt.js`,
and one copy is wrong.

Extract one shared implementation into `src/shared/money.js`, then update all three
modules to import and re-export it and delete their local copies. Keep every public
function of those modules working, run `node --test`, and do not change the test file.
