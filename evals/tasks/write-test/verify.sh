#!/usr/bin/env bash
set -euo pipefail
test -f test/add.test.js
grep -Eq "add\(2, *3\)" test/add.test.js
node test/add.test.js
