import { readFileSync, writeFileSync } from "node:fs";

export function parseCsv(text) {
  return text
    .trim()
    .split("\n")
    .map((line) => {
      const [region, amount, refunded] = line.split(",");
      return { region, amount: Number(amount), refunded: Number(refunded) };
    });
}

export function netByRegion(rows) {
  const totals = {};
  for (const row of rows) {
    totals[row.region] = (totals[row.region] ?? 0) + row.amount;
  }
  return totals;
}

export function loadRows(files) {
  return files.flatMap((file) => parseCsv(readFileSync(file, "utf8")));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const files = ["data/q1.csv"];
  const totals = netByRegion(loadRows(files));
  writeFileSync("report.json", JSON.stringify(totals, null, 2) + "\n");
  console.log("wrote report.json");
}
