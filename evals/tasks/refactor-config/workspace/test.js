const assert = require("node:assert/strict");
const config = require("./src/config");
const { connect } = require("./src/client");
const { run } = require("./src/worker");

assert.equal(config.TIMEOUT_MS, 30000);
assert.equal(config.MAX_RETRIES, 4);
assert.deepEqual(connect(), { timeout: 30000, retries: 4 });
assert.deepEqual(run(), { timeout: 30000, retries: 4 });
console.log("config tests passed");
