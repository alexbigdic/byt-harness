Migrate the user data pipeline according to `docs/migration.md`, then write an Excel report.

1. Normalize users as the spec describes (rename `full_name` to `name`, trim/lowercase
   emails, drop invalid records, sort by id) by changing `src/users.js` and any callers.
2. Keep `node --test` green without changing the test file.
3. Create `report.xlsx` with `write_xlsx`: one worksheet named `Users` whose first row is
   the header `id`, `name`, `email`, followed by one row per normalized user.
