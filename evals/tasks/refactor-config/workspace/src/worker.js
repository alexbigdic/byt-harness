const TIMEOUT_MS = 30000;
const MAX_RETRIES = 3;

function run() {
  return { timeout: TIMEOUT_MS, retries: MAX_RETRIES };
}

module.exports = { run };
