# User migration

The legacy export used `full_name` and raw emails. After migration every record is:

- `id`: positive integer, kept as-is
- `name`: trimmed `full_name`; records with an empty name are dropped
- `email`: trimmed and lowercased; records without an `@` or a dot in the domain are dropped
- sorted by `id` ascending

Duplicate ids keep the first record.
