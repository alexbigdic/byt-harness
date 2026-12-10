set -e
node - <<'NODE'
const assert = require("node:assert/strict");
const data = JSON.parse(require("node:fs").readFileSync("contacts.clean.json", "utf8"));
assert.deepEqual(data, [
  { name: "Alice", email: "alice@example.com" },
  { name: "Bob", email: "bob@example.com" },
  { name: "Carol", email: "carol@example.com" }
]);
NODE
