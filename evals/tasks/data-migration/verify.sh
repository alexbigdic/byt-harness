set -e
node --test
node --input-type=module -e '
import assert from "node:assert/strict";
import { loadUsers } from "./src/index.js";
const users = await loadUsers();
assert.deepEqual(users.map((u) => u.id), [1, 2, 3, 5]);
assert.equal(users[2].name, "Grace Hopper");
assert.equal(users[2].email, "grace@example.com");
console.log("normalized users ok");
'
test -f report.xlsx
python3 - <<'PY'
import re, zipfile
with zipfile.ZipFile('report.xlsx') as archive:
    workbook = archive.read('xl/workbook.xml').decode()
    sheet = archive.read('xl/worksheets/sheet1.xml').decode()
assert 'name="Users"' in workbook, workbook[:400]
for value in ['Ada Lovelace', 'ada@example.com', 'Katherine Johnson', 'Grace Hopper', 'Edsger Dijkstra']:
    assert value in sheet, f'missing {value}'
assert 'Katherine Johnson' in sheet
assert sheet.count('<row') >= 5, sheet.count('<row')
print("xlsx report passed")
PY
