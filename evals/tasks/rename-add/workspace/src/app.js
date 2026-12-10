import { add } from "./math.js";

export function total(values) {
  return values.reduce((sum, value) => add(sum, value), 0);
}
