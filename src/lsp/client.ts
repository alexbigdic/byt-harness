import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";

const MAX_MESSAGE_BYTES = 20 * 1024 * 1024;
const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;

export interface LspPosition {
  line: number;
  character: number;
}

export interface LspRange {
  start: LspPosition;
  end: LspPosition;
}

export interface LspLocation {
  uri: string;
  range: LspRange;
}

export interface LspDiagnostic {
  range: LspRange;
  severity?: number;
  message: string;
  source?: string;
  code?: string | number;
}

export interface LspHover {
  contents: string | { kind?: string; value?: string } | Array<string | { value?: string }>;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

/**
 * Minimal Language Server Protocol client over stdio: JSON-RPC framing,
 * request/response matching and diagnostics notifications. One client serves
 * one tool call and is always disposed afterwards.
 */
export class LspClient {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly pending = new Map<number, PendingRequest>();
  private readonly diagnostics = new Map<string, LspDiagnostic[]>();
  private readonly diagnosticsWaiters = new Map<string, Array<() => void>>();
  private buffer: Buffer = Buffer.alloc(0);
  private nextId = 1;
  private stderr = "";
  private closed = false;
  serverInfo: { name?: string; version?: string } | undefined;

  private constructor(child: ChildProcessWithoutNullStreams) {
    this.child = child;
    child.stdout.on("data", (chunk: Buffer) => this.onData(chunk));
    child.stderr.on("data", (chunk: Buffer) => {
      this.stderr = (this.stderr + chunk.toString()).slice(-8_000);
    });
    child.on("error", (error) => this.failAll(error));
    child.on("close", () => this.failAll(new Error("language server exited")));
  }

  static start(command: string, args: string[], cwd: string): LspClient {
    const child = spawn(command, args, {
      cwd,
      stdio: ["pipe", "pipe", "pipe"],
      env: process.env,
      shell: false,
    });
    return new LspClient(child);
  }

  get stderrTail(): string {
    return this.stderr;
  }

  request<T = unknown>(method: string, params: unknown, timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS): Promise<T> {
    if (this.closed) return Promise.reject(new Error("language server is closed"));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`LSP request timed out: ${method}`));
      }, timeoutMs);
      timer.unref();
      this.pending.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
        timer,
      });
      this.send({ jsonrpc: "2.0", id, method, params });
    });
  }

  notify(method: string, params: unknown): void {
    if (this.closed) return;
    this.send({ jsonrpc: "2.0", method, params });
  }

  async initialize(rootUri: string): Promise<void> {
    const result = await this.request<{ serverInfo?: { name?: string; version?: string } }>(
      "initialize",
      {
        processId: process.pid,
        clientInfo: { name: "byt-harness" },
        rootUri,
        capabilities: {
          workspace: { workspaceFolders: false },
          textDocument: {
            synchronization: { didSave: false, dynamicRegistration: false },
            definition: { linkSupport: true },
            hover: { contentFormat: ["plaintext", "markdown"] },
            references: {},
            publishDiagnostics: {},
          },
        },
      },
    );
    this.serverInfo = result?.serverInfo;
    this.notify("initialized", {});
  }

  diagnosticsFor(uri: string): LspDiagnostic[] | undefined {
    return this.diagnostics.get(uri);
  }

  waitForDiagnostics(uri: string, timeoutMs: number): Promise<LspDiagnostic[] | undefined> {
    const current = this.diagnostics.get(uri);
    if (current !== undefined) return Promise.resolve(current);
    return new Promise((resolve) => {
      const waiter = () => {
        clearTimeout(timer);
        resolve(this.diagnostics.get(uri));
      };
      const timer = setTimeout(() => {
        const list = this.diagnosticsWaiters.get(uri);
        if (list) this.diagnosticsWaiters.set(uri, list.filter((item) => item !== waiter));
        resolve(undefined);
      }, timeoutMs);
      timer.unref();
      const list = this.diagnosticsWaiters.get(uri) ?? [];
      list.push(waiter);
      this.diagnosticsWaiters.set(uri, list);
    });
  }

  async dispose(): Promise<void> {
    if (this.closed) return;
    try {
      await this.request("shutdown", null, 2_000);
    } catch {
      // Ignore: the server may already be gone.
    }
    this.notify("exit", null);
    await new Promise<void>((resolve) => {
      if (this.child.exitCode !== null) {
        resolve();
        return;
      }
      const timer = setTimeout(() => {
        this.child.kill("SIGKILL");
        resolve();
      }, 1_000);
      timer.unref();
      this.child.once("close", () => {
        clearTimeout(timer);
        resolve();
      });
    });
    this.closed = true;
  }

  private send(message: Record<string, unknown>): void {
    const body = JSON.stringify(message);
    const length = Buffer.byteLength(body);
    this.child.stdin.write(`Content-Length: ${length}\r\n\r\n${body}`);
  }

  private onData(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      const headerEnd = this.buffer.indexOf("\r\n\r\n");
      if (headerEnd < 0) return;
      const header = this.buffer.subarray(0, headerEnd).toString("ascii");
      const match = /content-length:\s*(\d+)/i.exec(header);
      if (!match) {
        this.buffer = this.buffer.subarray(headerEnd + 4);
        continue;
      }
      const length = Number(match[1]);
      if (length > MAX_MESSAGE_BYTES) {
        this.failAll(new Error(`language server message too large (${length} bytes)`));
        return;
      }
      if (this.buffer.length < headerEnd + 4 + length) return;
      const body = this.buffer.subarray(headerEnd + 4, headerEnd + 4 + length).toString("utf8");
      this.buffer = this.buffer.subarray(headerEnd + 4 + length);
      let message: Record<string, unknown>;
      try {
        message = JSON.parse(body) as Record<string, unknown>;
      } catch {
        continue;
      }
      this.dispatch(message);
    }
  }

  private dispatch(message: Record<string, unknown>): void {
    if (typeof message.id === "number" && ("result" in message || "error" in message)) {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      clearTimeout(pending.timer);
      if ("error" in message) {
        const error = message.error as { message?: string } | undefined;
        pending.reject(new Error(error?.message ?? "LSP error"));
      } else {
        pending.resolve(message.result);
      }
      return;
    }
    if (message.method === "textDocument/publishDiagnostics") {
      const params = message.params as { uri?: string; diagnostics?: LspDiagnostic[] } | undefined;
      if (params?.uri) {
        this.diagnostics.set(params.uri, params.diagnostics ?? []);
        const waiters = this.diagnosticsWaiters.get(params.uri) ?? [];
        this.diagnosticsWaiters.delete(params.uri);
        for (const waiter of waiters) waiter();
      }
    }
  }

  private failAll(error: Error): void {
    if (this.closed && this.pending.size === 0) return;
    this.closed = true;
    for (const [, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }
}
