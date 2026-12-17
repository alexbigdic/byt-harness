# Sessions

Each run can be persisted as a session with a JSONL transcript and metadata
under the sessions directory. Use `--continue` for the latest session of the
workspace, or `--resume <id>` for a specific one. Short IDs like `173642-843c99`
are accepted when the prefix is unique.

Sessions can be listed with `byt sessions`, exported to Markdown with
`byt export`, and renamed or deleted from the web UI.
