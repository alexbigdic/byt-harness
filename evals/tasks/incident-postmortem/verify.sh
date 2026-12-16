set -e
node --test
test -f metrics.json
test -f postmortem.docx
python3 - <<'PY'
import json, re, zipfile

expected_metrics = {
    "peakMinute": "2026-03-01T10:01",
    "peakErrors": 10,
    "totalErrors": 50,
    "topCode": "E42",
    "topCodeCount": 24,
}
with open("metrics.json", encoding="utf-8") as handle:
    actual = json.load(handle)
assert actual == expected_metrics, f"expected {expected_metrics}, got {actual}"

with zipfile.ZipFile("postmortem.docx") as archive:
    document = archive.read("word/document.xml").decode()
assert re.search(r'<w:pStyle w:val="Heading1"\s*/>', document), "missing heading style"
assert "<w:tbl>" in document, "missing table"
for text in ["Incident Postmortem", "Peak minute", "Total errors", "Top code"]:
    assert text in document, f"missing text: {text}"
assert expected_metrics["peakMinute"] in document
assert str(expected_metrics["peakErrors"]) in document
print("incident postmortem passed")
PY
