# Terminal UI

`byt --tui` opens a full-screen Ink interface with a fixed header, a status bar
and a scrolling transcript. Assistant output is rendered as Markdown with code
blocks; tool calls show a diff preview. Approval prompts show the full command
or diff and accept y (allow), a (always) or n (deny).

Keys: Enter sends, Ctrl+J inserts a newline, PgUp/PgDn scroll, Ctrl+C cancels
the current turn or exits when idle. `/resume <prefix>` restores a session.
