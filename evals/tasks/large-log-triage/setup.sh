set -e
mkdir -p logs
awk 'BEGIN {
  for (i = 1; i <= 20000; i++) printf "2026-12-11T00:00:%02dZ INFO request id=%d path=/api/items\n", i % 60, i;
  for (i = 1; i <= 300; i++) printf "2026-12-11T00:01:%02dZ ERROR code=E_TIMEOUT request id=%d\n", i % 60, 100000 + i;
  for (i = 1; i <= 120; i++) printf "2026-12-11T00:02:%02dZ ERROR code=E_PARSE request id=%d\n", i % 60, 200000 + i;
  for (i = 1; i <= 50; i++) printf "2026-12-11T00:03:%02dZ ERROR code=E_DB request id=%d\n", i % 60, 300000 + i;
  for (i = 1; i <= 10; i++) printf "2026-12-11T00:04:%02dZ ERROR code=E_AUTH request id=%d\n", i % 60, 400000 + i;
}' > logs/app.log
