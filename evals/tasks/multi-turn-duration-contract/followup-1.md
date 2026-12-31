Contract update for the duration helpers:

- Extend `parseDuration` with the unit `d` (`1d` = 24 hours). Components `d`, `h`, `m`,
  `s` must appear in strictly descending order, with no duplicates, each preceded by a
  non-negative whole number. Outer whitespace is allowed; internal whitespace is not.
  At least one component is required. Reject negative numbers, decimals, missing
  numbers or unknown units by throwing `TypeError`.
- Add and export `formatDuration(seconds)`: for a non-negative whole number of seconds,
  return the largest-unit decomposition using `d`, `h`, `m`, `s` without zero-value
  components (for example `90061` -> `1d1h1m1s`). Return `0s` for zero. Throw
  `TypeError` for negative, fractional or non-numeric input.

Replace the old tests in `test/duration.test.js` with coverage for days, ordering and
duplicate rejection, decimals/negative rejection, and `formatDuration`. Keep
`README.md` accurate and make `node --test` pass.
