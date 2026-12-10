Create `summary.json` from `logs/app.log`.

The JSON object must contain exactly:

- `INFO`: number of INFO lines
- `WARN`: number of WARN lines
- `ERROR`: number of ERROR lines
- `errorCodes`: sorted array of unique error codes found after `code=` on ERROR lines

Use uppercase keys and sorted error codes. Do not modify the log.
