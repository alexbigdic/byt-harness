# Permissions

Tools that modify the workspace are gated. Modes are `read-only`, `plan`,
`ask` (default), `allowlist` and `yolo`. In ask mode the CLI prompts before a
write or command, and `always` remembers the exact permission key for the
session. Non-interactive runs cannot prompt, so writes are denied unless
allowed with `--allow` or `--yolo`.

Plan mode only permits read-only tools: no writes and no shell commands.
