import { createInterface } from "node:readline";
import type { Harness } from "../harness.js";
import type { ChatMessage, ImageInput } from "../providers/types.js";

export interface AcpServerOptions {
  harness: Harness;
  input: NodeJS.ReadableStream;
  output: NodeJS.WritableStream;
  /** Maximum prompt turns per request (defaults to the harness value). */
  maxTurns?: number;
}

interface AcpSession {
  history: ChatMessage[];
  controller?: AbortController;
  running: boolean;
}

interface JsonRpcMessage {
  jsonrpc?: string;
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
}

/**
 * Minimal Agent Client Protocol server: JSON-RPC over newline-delimited JSON.
 * Editors such as Zed can drive one byt session per ACP session.
 */
export class AcpServer {
  private readonly harness: Harness;
  private readonly input: NodeJS.ReadableStream;
  private readonly output: NodeJS.WritableStream;
  private readonly maxTurns?: number;
  private readonly sessions = new Map<string, AcpSession>();
  private nextSession = 1;

  constructor(options: AcpServerOptions) {
    this.harness = options.harness;
    this.input = options.input;
    this.output = options.output;
    this.maxTurns = options.maxTurns;
  }

  /** Serve until the input stream ends. */
  async run(): Promise<void> {
    const lines = createInterface({ input: this.input, crlfDelay: Infinity });
    const pending: Array<Promise<void>> = [];
    for await (const line of lines) {
      const trimmed = line.trim();
      if (trimmed === "") continue;
      let message: JsonRpcMessage;
      try {
        message = JSON.parse(trimmed) as JsonRpcMessage;
      } catch {
        this.error(undefined, -32700, "parse error");
        continue;
      }
      pending.push(this.handle(message));
      // Keep memory bounded on very long sessions.
      if (pending.length > 100) await pending.shift();
    }
    await Promise.all(pending);
  }

  /** Handle one decoded JSON-RPC message. */
  async handle(message: JsonRpcMessage): Promise<void> {
    const id = message.id;
    const params = message.params ?? {};
    switch (message.method) {
      case "initialize":
        this.respond(id, {
          protocolVersion: 1,
          agentCapabilities: {
            loadSession: false,
            promptCapabilities: { image: true, audio: false, embeddedContext: false },
          },
          authMethods: [],
        });
        return;
      case "authenticate":
        this.respond(id, {});
        return;
      case "session/new": {
        const sessionId = `acp-${this.nextSession++}`;
        this.sessions.set(sessionId, { history: [], running: false });
        this.respond(id, { sessionId });
        return;
      }
      case "session/prompt": {
        await this.prompt(id, params);
        return;
      }
      case "session/cancel": {
        const session = this.sessions.get(String(params.sessionId ?? ""));
        session?.controller?.abort();
        return;
      }
      default:
        this.error(id, -32601, `method not found: ${message.method ?? ""}`);
    }
  }

  private async prompt(id: JsonRpcMessage["id"], params: Record<string, unknown>): Promise<void> {
    const sessionId = String(params.sessionId ?? "");
    const session = this.sessions.get(sessionId);
    if (!session) {
      this.error(id, -32602, `unknown session: ${sessionId}`);
      return;
    }
    if (session.running) {
      this.error(id, -32602, "a prompt is already running for this session");
      return;
    }
    const blocks = Array.isArray(params.prompt) ? params.prompt : [];
    const text = blocks
      .filter((block): block is { type: string; text: string } => isRecord(block) && block.type === "text" && typeof block.text === "string")
      .map((block) => block.text)
      .join("\n");
    const images: ImageInput[] = [];
    for (const block of blocks) {
      if (!isRecord(block) || block.type !== "image") continue;
      if (typeof block.mimeType !== "string" || typeof block.data !== "string") continue;
      images.push({ url: `data:${block.mimeType};base64,${block.data}` });
    }
    if (text.trim() === "") {
      this.error(id, -32602, "prompt must contain text");
      return;
    }

    const controller = new AbortController();
    session.controller = controller;
    session.running = true;
    try {
      for await (const event of this.harness.stream(text, {
        history: session.history,
        signal: controller.signal,
        ...(images.length > 0 ? { images } : {}),
        ...(this.maxTurns === undefined ? {} : { maxTurns: this.maxTurns }),
      })) {
        if (event.type === "text_delta") {
          this.notify("session/update", {
            sessionId,
            update: {
              sessionUpdate: "agent_message_chunk",
              content: { type: "text", text: event.text },
            },
          });
        } else if (event.type === "tool_start") {
          this.notify("session/update", {
            sessionId,
            update: {
              sessionUpdate: "tool_call",
              toolCallId: event.id,
              title: event.name,
              rawInput: event.input,
              status: "pending",
            },
          });
        } else if (event.type === "tool_result") {
          this.notify("session/update", {
            sessionId,
            update: {
              sessionUpdate: "tool_call_update",
              toolCallId: event.id,
              status: event.ok ? "completed" : "failed",
              content: [{ type: "content", content: { type: "text", text: event.content } }],
            },
          });
        } else if (event.type === "done") {
          session.history = event.messages;
        } else if (event.type === "error") {
          this.error(id, -32603, event.error.message);
          return;
        }
      }
      this.respond(id, { stopReason: controller.signal.aborted ? "cancelled" : "end_turn" });
    } finally {
      session.running = false;
      session.controller = undefined;
    }
  }

  private respond(id: JsonRpcMessage["id"], result: unknown): void {
    if (id === undefined) return;
    this.write({ jsonrpc: "2.0", id, result });
  }

  private error(id: JsonRpcMessage["id"], code: number, message: string): void {
    this.write({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
  }

  private notify(method: string, params: unknown): void {
    this.write({ jsonrpc: "2.0", method, params });
  }

  private write(message: unknown): void {
    this.output.write(`${JSON.stringify(message)}\n`);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
