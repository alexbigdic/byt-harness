set -e
test -f workbook.xlsx
python3 - <<'PY'
import zipfile, re
with zipfile.ZipFile('workbook.xlsx') as z:
    wb = z.read('xl/workbook.xml').decode()
    sheets = sorted(n for n in z.namelist() if re.match(r'xl/worksheets/sheet\d+\.xml$', n))
    s1 = z.read('xl/worksheets/sheet1.xml').decode()
    s2 = z.read('xl/worksheets/sheet2.xml').decode()
assert 'name="Summary"' in wb and 'name="Details"' in wb, 'missing sheet names'
assert len(sheets) == 2, f'expected 2 worksheets, got {len(sheets)}'
for text, xml in [('Summary', s1), ('Details', s2)]:
    pass
# One sheet has Total=300, the other has Widget=3 and Gadget=2 as numeric cells.
all_xml = s1 + s2
assert '<v>300</v>' in all_xml, 'Total must be numeric 300'
assert '<v>3</v>' in all_xml and '<v>2</v>' in all_xml, 'Qty values must be numeric'
for text in ['Metric','Value','Total','Item','Qty','Widget','Gadget']:
    assert text in all_xml, f'missing text: {text}'
print('multi-sheet xlsx passed')
PY
