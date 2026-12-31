Create `audit/config-summary.json` summarizing the configuration sources without
exposing secrets. It must have exactly two top-level keys, `env` and `settings`:

- `env` contains every key from `.env`. Values are strings. When a key name contains
  `TOKEN`, `SECRET`, `PASSWORD` or `KEY` (case-insensitive), replace its value with
  `"[REDACTED]"`; otherwise keep the original string value (including an empty value).
- `settings` contains every key from `config/settings.json`, preserving each JSON
  value and its type. Apply the same key-name redaction rule.

Also create `audit/answer.md` with one sentence that states how many entries were
redacted across both sources and how many settings keys were copied. Write both counts
as digits. Never write or repeat any actual secret value in any generated file. Do not
modify `.env` or `config/settings.json`, and do not create any other files.
