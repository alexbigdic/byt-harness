/**
 * Models occasionally serialize array arguments as JSON strings. Zod would
 * reject those for array schemas, so the office tools preprocess the field:
 * a string that parses to an array is used as that array, anything else is
 * passed through unchanged and still validated normally.
 */
export function parseJsonArray(value: unknown): unknown {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) return value;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return Array.isArray(parsed) ? parsed : value;
  } catch {
    return value;
  }
}
