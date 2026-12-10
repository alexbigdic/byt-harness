Clean up `contacts.json`.

Create `contacts.clean.json` as a JSON array with these rules:

- Trim names.
- Lowercase emails.
- Drop entries without a valid email (must contain `@`).
- Deduplicate by email, keeping the first entry.
- Sort by email ascending.
- Keep only `name` and `email` fields.

Example shape: `[{"name":"Alice","email":"alice@example.com"}]`.
Do not modify `contacts.json`.
