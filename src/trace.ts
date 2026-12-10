import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

export interface TraceSink {
  write(event: Record<string, unknown>): void;
}

/** Append-only JSONL trace. */
export class JsonlTrace implements TraceSink {
  constructor(readonly path: string) {
    mkdirSync(dirname(path), { recursive: true });
  }

  write(event: Record<string, unknown>): void {
    appendFileSync(this.path, `${JSON.stringify({ ts: new Date().toISOString(), ...event })}\n`);
  }
}

export class MemoryTrace implements TraceSink {
  readonly events: Array<Record<string, unknown>> = [];

  write(event: Record<string, unknown>): void {
    this.events.push(event);
  }
}
