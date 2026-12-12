set -e
test -f deck.pptx
python3 - <<'PY'
import zipfile, re
with zipfile.ZipFile('deck.pptx') as z:
    names = z.namelist()
    s1 = z.read('ppt/slides/slide1.xml').decode()
    s2 = z.read('ppt/slides/slide2.xml').decode()
    for text in ['Project Update','Q4 2026','Revenue up','APAC led growth','Region','Sales','APAC','42']:
        assert text in s1, f'slide1 missing {text}'
    assert 'Questions' in s2, 'slide2 missing title'
    notes = [n for n in names if re.match(r'ppt/notesSlides/notesSlide\d+\.xml$', n)]
    assert notes, 'no speaker notes part'
    notes_xml = ''.join(z.read(n).decode() for n in notes)
    assert 'Mention the hiring plan' in notes_xml, 'notes missing text'
print('rich pptx passed')
PY
