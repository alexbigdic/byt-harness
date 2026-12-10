set -e
python3 - <<'PY'
import zipfile
def slide(text):
    return ('<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree><p:sp><p:txBody>'
            f'<a:p><a:r><a:t>{text}</a:t></a:r></a:p>'
            '</p:txBody></p:sp></p:spTree></p:cSld></p:sld>')
with zipfile.ZipFile('deck.pptx', 'w', zipfile.ZIP_DEFLATED) as archive:
    archive.writestr('ppt/slides/slide1.xml', slide('Roadmap'))
    archive.writestr('ppt/slides/slide2.xml', slide('Q1 launch'))
    archive.writestr('ppt/slides/slide3.xml', slide('Hiring'))
PY
