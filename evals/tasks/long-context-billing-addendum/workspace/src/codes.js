export function normalizePlan(code) {
  if (code === "SVC-STD") return "standard";
  if (code === "SVC-ENT") return "enterprise";
  if (code === "SVC-OLD") return "legacy";
  return "standard";
}
