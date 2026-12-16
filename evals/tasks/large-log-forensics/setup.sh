set -e
mkdir -p logs
python3 - <<'PY'
import random
random.seed(7)
endpoints = ["/api/users", "/api/orders", "/api/payments", "/api/search", "/api/login", "/api/inventory"]
start = 1709280000
lines = []
for i in range(30000):
    ts = start + i * 7
    stamp = f"2026-03-01T{(ts // 3600) % 24:02d}:{(ts // 60) % 60:02d}:{ts % 60:02d}Z"
    roll = random.random()
    if roll < 0.05:
        lines.append(f"{stamp} level=INFO msg=batch flush completed records={random.randint(1, 50)}")
        continue
    endpoint = random.choice(endpoints)
    if roll < 0.11:
        status, duration = 500, random.randint(80, 1200)
        if i % 3 != 0:
            endpoint = random.choices(endpoints, weights=[1, 1, 4, 1, 1, 1], k=1)[0]
        if i == 5:
            endpoint, duration = "/api/login", 900
        if i == 12345:
            endpoint, duration = "/api/search", 9000
    elif roll < 0.15:
        status, duration = 404, random.randint(1, 40)
    else:
        status, duration = 200, random.randint(2, 260)
    lines.append(
        f"{stamp} level=INFO method=GET path={endpoint} status={status} duration_ms={duration}"
    )
open("logs/app.log", "w").write("\n".join(lines) + "\n")
PY
