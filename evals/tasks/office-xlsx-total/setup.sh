set -e
python3 - <<'PY'
import zipfile
shared = ('<sst><si><t>Name</t></si><si><t>Score</t></si><si><t>Alice</t></si>'
          '<si><t>Bob</t></si></sst>')
sheet = ('<worksheet><sheetData>'
         '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>'
         '<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>42</v></c></row>'
         '<row r="3"><c r="A3" t="s"><v>3</v></c><c r="B3"><v>58</v></c></row>'
         '</sheetData></worksheet>')
with zipfile.ZipFile('scores.xlsx', 'w', zipfile.ZIP_DEFLATED) as archive:
    archive.writestr('xl/sharedStrings.xml', shared)
    archive.writestr('xl/worksheets/sheet1.xml', sheet)
PY
