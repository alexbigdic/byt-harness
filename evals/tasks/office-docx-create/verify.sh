set -e
test -f summary.docx
python3 - <<'PY'
import re, zipfile
with zipfile.ZipFile('summary.docx') as archive:
    xml = archive.read('word/document.xml').decode()
paragraphs = re.findall(r'<w:p[ >].*?</w:p>', xml, re.S)
texts = []
for paragraph in paragraphs:
    texts.append(''.join(re.findall(r'<w:t[^>]*>(.*?)</w:t>', paragraph, re.S)))
assert texts == ['Q4 Summary', 'Revenue: 42', 'Next: hiring'], texts
print('docx create passed')
PY
