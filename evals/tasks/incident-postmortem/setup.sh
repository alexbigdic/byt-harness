set -e
mkdir -p data
python3 - <<'PY'
import random
random.seed(11)
# Per-minute totals are fixed so the expected answer is stable.
plan = {
    "10:01": 10, "10:03": 10, "10:05": 7, "10:07": 6, "10:09": 5,
    "10:00": 3, "10:02": 2, "10:04": 1, "10:06": 4, "10:08": 2,
}
order = list(plan)
random.shuffle(order)  # insertion order intentionally differs from chronological order
lines = []
for minute in order:
    total = plan[minute]
    for index in range(total):
        level = "FATAL" if (minute == "10:01" and index == 0) else "ERROR"
        if minute == "10:09" and index == 0:
            code = "E9"
        elif minute == "10:07" and index == 0:
            code = "E7"
        elif index % 4 == 0:
            code = "E42"
        elif index % 4 == 1:
            code = "E7" if minute == "10:07" else "E9"
        else:
            code = "E42" if index % 3 == 0 else random.choice(["E1", "E5", "E9"])
        lines.append(f"2026-03-01T{minute}:{index:02d}Z level={level} code={code} msg=request failed")
    for index in range(random.randint(1, 4)):
        lines.append(f"2026-03-01T{minute}:{index:02d}Z level=INFO code=OK msg=heartbeat")
random.shuffle(lines)
open("data/incident.log", "w").write("\n".join(lines) + "\n")
PY
