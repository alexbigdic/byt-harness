#!/usr/bin/env bash
set -euo pipefail
node -e "const { add } = require('./add'); if (add(2, 3) !== 5) process.exit(1);"
