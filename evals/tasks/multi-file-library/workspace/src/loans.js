export function dueDate(start, days) {
  const date = new Date(start);
  if (Number.isNaN(date.getTime())) throw new Error("invalid start date");
  if (!Number.isInteger(days) || days < 0) throw new Error("invalid days");
  date.setUTCDate(date.getUTCDate() + days - 1);
  return date.toISOString();
}

export function fineFor(loan, now = new Date(), rate = 0.5) {
  if (loan.returnedAt) return 0;
  const overdueMs = new Date(now).getTime() - new Date(loan.due).getTime();
  if (overdueMs <= 0) return 0;
  const days = Math.ceil(overdueMs / 86_400_000);
  return Math.floor(days * rate);
}
