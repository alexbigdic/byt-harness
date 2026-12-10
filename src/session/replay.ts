import { readFile } from "node:fs/promises";

export interface ReplayResult {
  events: number;
  skippedLines: number;
}

export async function replayTrace(
  path: string,
  write: (text: string) => void = (text) => process.stdout.write(text),
): Promise<ReplayResult> {
  const raw = await readFile(path, "utf8");
  let events = 0;
  let skippedLines = 0;
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    let event: Record<string, unknown>;
    try {
      event = JSON.parse(line) as Record<string, unknown>;
    } catch {
      skippedLines += 1;
      continue;
    }
    events += 1;
    switch (event.type) {
      case "run_start":
        write(`# byt trace — model=${String(event.model)} workspace=${String(event.workspace)}\n\n`);
        break;
      case "assistant":
        if (typeof event.content === "string" && event.content) {
          write(`${event.content}\n`);
        }
        for (const call of asArray(event.tool_calls)) {
          const record = call as Record<string, unknown>;
          write(`→ ${String(record.name)} ${String(record.arguments ?? "")}\n`);
        }
        break;
      case "tool_decision":
        if (event.allowed === false) {
          write(`✗ ${String(event.name)}: ${String(event.reason)}\n`);
        }
        break;
      case "tool_result":
        write(`\n[${event.ok === false ? "error" : "ok"}] ${String(event.name)}\n${String(event.content ?? "")}\n`);
        break;
      case "context_compact":
        write(`\n[context compacted: ${String(event.before_tokens)} → ${String(event.after_tokens)} tokens]\n\n`);
        break;
      case "error":
      case "run_error":
        write(`\n[error] ${String(event.message)}\n`);
        break;
      default:
        break;
    }
  }
  return { events, skippedLines };
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}
