set -e
test -f answer.json
python3 - <<'PY'
import json

expected = {"endpoint": "/api/payments", "totalMs": 387156}
with open("answer.json", encoding="utf-8") as handle:
    actual = json.load(handle)
assert isinstance(actual, dict), actual
assert set(actual) == {"endpoint", "totalMs"}, actual
assert actual == expected, f"expected {expected}, got {actual}"
print("forensics answer correct")
PY
