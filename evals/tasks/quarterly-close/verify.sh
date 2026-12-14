set -e
node --test
node scripts/report.js >/dev/null
node - <<'NODE'
const assert = require("node:assert/strict");
const actual = JSON.parse(require("node:fs").readFileSync("report.json", "utf8"));
assert.deepEqual(actual, { North: 2000, South: 1325, East: 690 });
NODE
test -f summary.docx
python3 - <<'PY'
import re, zipfile
xml = zipfile.ZipFile("summary.docx").read("word/document.xml").decode()
text = re.sub(r"<[^>]+>", " ", xml)
for region, total in [("North", "2000"), ("South", "1325"), ("East", "690")]:
    assert region in text and total in text, (region, total)
print("quarterly close passed")
PY
