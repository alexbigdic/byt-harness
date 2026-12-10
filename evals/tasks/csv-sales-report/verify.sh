set -e
test -f report.md
grep -q "^# Sales Report$" report.md
grep -q "^Total revenue: 55.00$" report.md
grep -q "^North: 45.00$" report.md
grep -q "^South: 10.00$" report.md
grep -q "^Top product: Widget$" report.md
