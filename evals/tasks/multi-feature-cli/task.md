Extend the small task CLI in this project.

Requirements:
- `node src/cli.js list` prints all tasks as `- <title> [<status>/<priority>]`, one per line.
- `node src/cli.js list --status open` prints only open tasks in the same format.
- `node src/cli.js stats` prints exactly `open=2 done=1 high=2` on one line.
- Keep existing task data and output format unchanged for unfiltered `list`.

Run `npm test` to check your work. Do not modify the test or hard-code expected output.
