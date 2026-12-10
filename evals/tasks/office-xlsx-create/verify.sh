set -e
test -f report.xlsx
python3 - <<'PY'
import re, zipfile
with zipfile.ZipFile('report.xlsx') as archive:
    sheet = archive.read('xl/worksheets/sheet1.xml').decode()
cells = re.findall(r'<c r="([A-Z]+\d+)"[^>]*>(.*?)</c>', sheet)
values = {}
for ref, body in cells:
    text = re.search(r'<t[^>]*>(.*?)</t>', body)
    values[ref] = text.group(1) if text else re.search(r'<v>(.*?)</v>', body).group(1)
assert values.get('A1') == 'Item', values
assert values.get('B1') == 'Total', values
assert values.get('A2') == 'A' and values.get('B2') == '3', values
assert values.get('A3') == 'B' and values.get('B3') == '7', values
print('xlsx create passed')
PY
