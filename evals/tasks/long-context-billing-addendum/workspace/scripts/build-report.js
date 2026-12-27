import { readFile, writeFile } from "node:fs/promises";
import { buildReport } from "../src/report.js";

const raw = await readFile(new URL("../data/transactions.json", import.meta.url), "utf8");
const report = buildReport(JSON.parse(raw));
await writeFile(new URL("../report.json", import.meta.url), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report.totals));
