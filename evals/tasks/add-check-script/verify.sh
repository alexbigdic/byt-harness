#!/usr/bin/env bash
set -euo pipefail
node -e "const p=require('./package.json'); if (!p.scripts || typeof p.scripts.check !== 'string' || !p.scripts.build) process.exit(1);"
npm run --silent check
