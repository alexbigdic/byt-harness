`logs/app.log` is a large access log (about 3 MB).

Among entries with `status=500`, find the endpoint (`path=...`) with the highest
**total** `duration_ms`. Write exactly one JSON object to `answer.json`:

```json
{"endpoint": "/api/...", "totalMs": 12345}
```

No other keys and no surrounding text. The winner is decided by the sum over all
matching lines, not by a single slow request.
