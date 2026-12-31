# Duration parser

`src/duration.js` exports `parseDuration(text)`.

The input is a trimmed, non-empty sequence of whole-number components using `h`
(hours), `m` (minutes) and `s` (seconds), in that descending order. For example,
`1h30m` returns `5400` and `90m` returns `5400`. Outer whitespace is ignored.
Invalid input throws `TypeError`.
