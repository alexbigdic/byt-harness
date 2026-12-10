set -e
python3 - <<'PY'
import zipfile
xml = ('<?xml version="1.0"?><w:document xmlns:w="x"><w:body><w:p><w:r><w:t>'
       'Project Atlas launches on 2026-01-15. Budget: $42,000.'
       '</w:t></w:r></w:p></w:body></w:document>')
with zipfile.ZipFile('brief.docx', 'w', zipfile.ZIP_DEFLATED) as archive:
    archive.writestr('word/document.xml', xml)
PY
