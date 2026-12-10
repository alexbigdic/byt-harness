set -e
test -f answer.txt
test "$(tr -d '\r' < answer.txt)" = "E_TIMEOUT 300"
