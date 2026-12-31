Implement `src/repl.js` so that `node src/repl.js` reads UTF-8 lines from stdin and
implements a small inventory REPL. It must work with piped input (no TTY), print no
prompt or banner, and answer each command with a single line ending in `\n`.

Commands:

- Empty or whitespace-only lines are ignored.
- `add <name> <qty>`: `<name>` must match `[a-z][a-z0-9_-]*`; `<qty>` must be a
  non-negative whole number matching `[0-9]+`. Adds to an existing item or creates it.
  Reply `OK add <name> <newTotal>`.
- `remove <name> <qty>`: same name/quantity syntax. If the item is unknown or `<qty>`
  exceeds its stock, reply `ERR insufficient`. Otherwise subtract it (removing the
  item when its total reaches zero) and reply `OK remove <name> <remaining>`.
- `list`: takes no arguments. Reply `LIST` when the inventory is empty, otherwise
  `LIST name=qty,...` sorted alphabetically by name (e.g. `LIST apples=4,bananas=2`).
- `quit`: takes no arguments, writes nothing, and exits with status 0. Ignore any
  further input.
- A line whose first token is not one of these commands replies `ERR unknown command`.
- A known command with wrong arguments or an invalid name replies `ERR invalid command`.
- A valid `add`/`remove` with an invalid quantity replies `ERR invalid quantity`.

End-of-file exits cleanly with status 0. Keep `node --test` green.
