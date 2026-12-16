An incident happened on 2026-03-01. `data/incident.log` is the raw log and `src/analyze.js`
is the analysis script, but it has bugs: `node --test` fails and `node src/analyze.js
data/incident.log > metrics.json` gives wrong numbers.

Fix `src/analyze.js` (do not change the tests), then:

1. Run `node src/analyze.js data/incident.log > metrics.json` and leave the exact JSON there.
2. Create `postmortem.docx` with `write_docx` using structured blocks:
   - a level-1 heading `Incident Postmortem`
   - a paragraph `Peak minute: <peakMinute> (<peakErrors> errors)`
   - a table with header row `Metric` / `Value`, then rows
     `Peak minute`, `Peak errors`, `Total errors`, `Top code` with the matching values.

Run `node --test` before you finish.
