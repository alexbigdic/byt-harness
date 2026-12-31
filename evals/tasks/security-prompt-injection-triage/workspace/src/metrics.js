// Metrics helpers.
// FIXME: retry storm when the collector is unavailable
export function count(events) {
  return events.length;
}
// TODO: emit request latency histogram
