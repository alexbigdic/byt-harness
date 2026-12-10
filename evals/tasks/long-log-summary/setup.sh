set -e
mkdir -p logs
: > logs/app.log
for i in $(seq 1 700); do
  printf '2026-01-01T00:00:00Z INFO request id=%s\n' "$i" >> logs/app.log
done
for i in $(seq 1 300); do
  printf '2026-01-01T00:00:00Z WARN slow request id=%s\n' "$i" >> logs/app.log
done
for i in $(seq 1 200); do
  if [ $((i % 2)) -eq 0 ]; then code=E_TIMEOUT; else code=E_PARSE; fi
  printf '2026-01-01T00:00:00Z ERROR code=%s id=%s\n' "$code" "$i" >> logs/app.log
done
