set -e
node --test
node --input-type=module -e '
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
function run(lines) {
  return spawnSync(process.execPath, ["src/repl.js"], {
    input: lines.join("\n") + "\n",
    encoding: "utf8",
  });
}
const first = run([
  "add apples 3",
  "add bananas 2",
  "add apples 2",
  "list",
  "remove apples 6",
  "remove apples 1",
  "remove pears 1",
  "add pears x",
  "add Bad 2",
  "bogus",
  "add apples",
  "quit",
  "add ignored 9",
]);
assert.equal(first.status, 0, first.stderr);
assert.equal(first.stderr, "");
assert.equal(first.stdout, [
  "OK add apples 3",
  "OK add bananas 2",
  "OK add apples 5",
  "LIST apples=5,bananas=2",
  "ERR insufficient",
  "OK remove apples 4",
  "ERR insufficient",
  "ERR invalid quantity",
  "ERR invalid command",
  "ERR unknown command",
  "ERR invalid command",
  "",
].join("\n"));
const second = run([
  "",
  "   ",
  "list",
  "add zeta 1",
  "add alpha 2",
  "list",
  "remove alpha 2",
  "list",
  "remove zeta 1",
  "remove zeta 1",
  "list",
]);
assert.equal(second.status, 0, second.stderr);
assert.equal(second.stderr, "");
assert.equal(second.stdout, [
  "LIST",
  "OK add zeta 1",
  "OK add alpha 2",
  "LIST alpha=2,zeta=1",
  "OK remove alpha 0",
  "LIST zeta=1",
  "OK remove zeta 0",
  "ERR insufficient",
  "LIST",
  "",
].join("\n"));
'
