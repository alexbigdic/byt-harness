Fix the failing JavaScript library project. The project is split across `src/store.js`,
`src/loans.js`, and `src/index.js`; the public API is re-exported from `src/index.js`.

Required behavior:
- `createStore(books)` tracks total and available copies; `checkout(id, days, now)` takes one
  available copy and returns a loan with an ISO `due` date; `returnBook(loanId, now)` gives it back.
- A checkout with no available copies must throw.
- `activeLoans()` excludes returned loans.
- `dueDate(start, days)` adds whole UTC days; `fineFor(loan, now, rate=0.5)` charges
  `overdueDays * rate`, rounded to 2 decimals, and is 0 when not overdue or already returned.
- `listBooks()` returns snapshots, not the store's internal objects.

Run `node --test` repeatedly, fix the source files, and leave `test/library.test.js` unchanged.
