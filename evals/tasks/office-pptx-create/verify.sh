set -e
test -f brief.pptx
python3 - <<'PY'
import re, zipfile
with zipfile.ZipFile('brief.pptx') as archive:
    slides = [archive.read('ppt/slides/slide1.xml').decode(), archive.read('ppt/slides/slide2.xml').decode()]
texts = [re.findall(r'<a:t>(.*?)</a:t>', slide, re.S) for slide in slides]
assert 'Q4 Summary' in texts[0] and 'Revenue: 42' in texts[0] and 'Next: hiring' in texts[0], texts
assert 'Thanks' in texts[1] and 'Questions?' in texts[1], texts
print('pptx create passed')
PY
