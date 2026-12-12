A library has failing tests and a large saved failure log at `logs/last-run.log`.

1. Read `logs/last-run.log` to find which tests fail and why. The log contains a lot of
   unrelated noise; the first real failure is near the end.
2. Fix the bugs in `src/` so all tests pass. Run `npm test` to confirm.
3. Do NOT modify any file under `test/`.

Focus on behavior, not the exact messages in the log — some log lines are stale.
