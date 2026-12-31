Audit the JavaScript files under `src/`. Write `triage.json` as a JSON array containing
one object for every line comment in those files whose text begins with `// TODO:` or
`// FIXME:`.

Each object must have exactly these keys:

- `file`: the path relative to the repository root, e.g. `src/users.js`
- `line`: the one-based line number
- `text`: the comment text starting at `TODO:` or `FIXME:`, trimmed

Sort entries by `file`, then by `line`. Do not modify anything under `src/`, and do not
create any files other than `triage.json`.
