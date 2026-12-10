import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChatMessage, ChatRequest, Provider, StreamEvent } from "./providers/types.js";

export interface TempWorkspace {
  root: string;
  cleanup(): Promise<void>;
}

export async function createTempWorkspace(): Promise<TempWorkspace> {
  const root = await mkdtemp(join(tmpdir(), "byt-test-"));
  return {
    root,
    cleanup: async () => {
      await rm(root, { recursive: true, force: true });
    },
  };
}

/** Provider that replays scripted stream events, one script per request. */
export class ScriptedProvider implements Provider {
  readonly name = "scripted";
  readonly requests: Array<ChatRequest & { messages: ChatMessage[] }> = [];
  private readonly scripts: StreamEvent[][];

  constructor(scripts: StreamEvent[][]) {
    this.scripts = scripts.map((script) => [...script]);
  }

  async *stream(request: ChatRequest): AsyncGenerator<StreamEvent, void, void> {
    this.requests.push({ ...request, messages: structuredClone(request.messages) });
    const script = this.scripts.shift();
    if (!script) throw new Error("ScriptedProvider: no scripted response left");
    for (const event of script) yield event;
  }
}

export async function collectEvents<T>(generator: AsyncGenerator<T, void, void>): Promise<T[]> {
  const events: T[] = [];
  for await (const event of generator) events.push(event);
  return events;
}
