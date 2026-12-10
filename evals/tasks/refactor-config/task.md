Centralize the duplicated connection settings in this JavaScript project.

- Add `TIMEOUT_MS = 30000` and `MAX_RETRIES = 4` to `src/config.js`.
- Update `src/client.js` and `src/worker.js` to import those values instead of defining
  their own copies.
- Keep the existing exported functions and make `npm test` pass. Do not change `test.js`.
