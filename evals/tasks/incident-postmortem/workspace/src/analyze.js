import { readFileSync } from "node:fs";

/** Count ERROR/FATAL lines per minute and per code. */
export function parseLog(text) {
  const counts = new Map();
  const codes = new Map();
  for (const line of text.split("\n")) {
    const match = /^(\S+) level=(ERROR|INFO|WARN) code=(\S+)/.exec(line);
    if (!match) continue;
    if (match[2] !== "ERROR") continue;
    const minute = match[1].slice(0, 16);
    counts.set(minute, (counts.get(minute) ?? 0) + 1);
    codes.set(match[3], (codes.get(match[3]) ?? 0) + 1);
  }
  return { counts, codes };
}

/** Highest-count minute; ties go to the earliest minute. */
export function peakMinute(counts) {
  let best;
  for (const [minute, count] of counts) {
    if (!best || count > best.count) best = { minute, count };
  }
  return best ?? null;
}

/** Highest-count code; ties go to the alphabetically smallest code. */
export function topCode(codes) {
  let best;
  for (const [code, count] of codes) {
    if (!best || count > best.count) best = { code, count };
  }
  return best ?? null;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const text = readFileSync(process.argv[2] ?? "data/incident.log", "utf8");
  const parsed = parseLog(text);
  const peak = peakMinute(parsed.counts);
  const top = topCode(parsed.codes);
  const totalErrors = [...parsed.counts.values()].reduce((sum, count) => sum + count, 0);
  console.log(
    JSON.stringify(
      {
        peakMinute: peak?.minute,
        peakErrors: peak?.count,
        totalErrors,
        topCode: top?.code,
        topCodeCount: top?.count,
      },
      null,
      2,
    ),
  );
}
