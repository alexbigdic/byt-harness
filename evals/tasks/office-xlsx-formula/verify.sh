set -e
test -f calc.xlsx
python3 - <<'PY'
import zipfile, re
with zipfile.ZipFile('calc.xlsx') as z:
    xml = z.read('xl/worksheets/sheet1.xml').decode()
assert '<f>B2*C2</f><v>10</v>' in xml, 'missing first formula/cached value'
assert '<f>B3*C3</f><v>7</v>' in xml, 'missing second formula/cached value'
for text in ['Item','Qty','Price','Total','Widget','Gadget']:
    assert text in xml, f'missing text: {text}'
print('formula xlsx passed')
PY
