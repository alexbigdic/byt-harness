# Web UI

`byt serve` exposes a local HTTP API and a single-page web UI. The UI streams
assistant text over SSE, renders Markdown, lists sessions newest first, and
supports attaching images by picker, paste or drag and drop (thumbnails are
shown before sending). Sessions can be renamed or deleted from the sidebar.

The server binds to loopback by default; binding elsewhere requires a bearer
token. Concurrent runs on the same session are rejected with 409.
