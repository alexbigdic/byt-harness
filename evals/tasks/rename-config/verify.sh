#!/usr/bin/env bash
set -euo pipefail
node -e "const c = require('./config'); if (c.newName !== 42 || 'oldName' in c) process.exit(1);"
