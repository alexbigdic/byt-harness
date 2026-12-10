import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";

export const MCP_PROTOCOL_VERSION = "2024-11-05";

export interface McpServerConfig {
  name: string;
  command: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
}

export interface McpToolDefinition {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  annotations?: {
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
    openWorldHint?: boolean;
  };
}

export interface McpContent {
  type: string;
  text?: string;
  data?: string;
  mimeType?: string;
  [key: string]: unknown;
}

export interface McpCallResult {
  content?: McpContent[];
  structuredContent?: unknown;
  isError?: boolean;
  [key: string]: unknown;
}

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: number;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

interface Pending {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: NodeJS.Timeout;
}

export class McpError extends Error {
  constructor(message: string, readonly server?: string) {
    super(server ? `[mcp:${server}] ${message}` : message);
    this.name = "McpError";
  }
}

/**
 * Minimal MCP stdio client. It speaks newline-delimited JSON-RPC 2.0, the
 * transport used by the official TypeScript/Python MCP servers.
 */
export class McpClient {
  readonly config: McpServerConfig;
  private child: ChildProcessWithoutNullStreams | undefined;
  private pending = new Map<number, Pending>();
  private nextId = 1;
  private started = false;
  private closing = false;
  private stderr = "";
  private cachedTools: McpToolDefinition[] | undefined;
  private readonly timeoutMs: number;

  constructor(config: McpServerConfig, options: { timeoutMs?: number } = {}) {
    this.config = config;
    this.timeoutMs = options.timeoutMs ?? 30_000;
  }

  get name(): string {
    return this.config.name;
  }

  async start(): Promise<void> {
    if (this.started) return;
    if (this.closing) throw new McpError("client is closed", this.name);
    if (this.child) throw new McpError("client is already starting", this.name);
    const child = spawn(this.config.command, this.config.args ?? [], {
      cwd: this.config.cwd,
      env: { ...process.env, ...(this.config.env ?? {}) },
      stdio: ["pipe", "pipe", "pipe"],
      shell: false,
    });
    this.child = child;
    child.stderr.on("data", (chunk: Buffer) => {
      this.stderr = (this.stderr + chunk.toString("utf8")).slice(-8_000);
    });
    child.on("error", (error) => {
      this.rejectAll(new McpError(`failed to start: ${error.message}`, this.name));
    });
    child.on("exit", (code, signal) => {
      if (this.closing) return;
      const detail = this.stderr.trim() ? `: ${this.stderr.trim().slice(-1_000)}` : "";
      this.rejectAll(new McpError(`server exited (${code ?? signal ?? "unknown"})${detail}`, this.name));
      this.started = false;
    });
    const lines = createInterface({ input: child.stdout });
    lines.on("line", (line) => this.onLine(line));

    try {
      await this.request("initialize", {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "byt-harness", version: "0.6.0" },
      });
      this.notify("notifications/initialized", {});
      this.started = true;
    } catch (error) {
      await this.close();
      throw error;
    }
  }

  async listTools(force = false): Promise<McpToolDefinition[]> {
    if (this.cachedTools && !force) return this.cachedTools;
    await this.start();
    const result = (await this.request("tools/list", {})) as { tools?: unknown };
    if (!Array.isArray(result.tools)) {
      throw new McpError("tools/list returned no tools array", this.name);
    }
    this.cachedTools = result.tools as McpToolDefinition[];
    return this.cachedTools;
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<McpCallResult> {
    await this.start();
    return (await this.request("tools/call", { name, arguments: args })) as McpCallResult;
  }

  async close(): Promise<void> {
    if (this.closing) return;
    this.closing = true;
    this.rejectAll(new McpError("client closed", this.name));
    const child = this.child;
    if (!child) return;
    try {
      child.stdin.end();
      child.kill("SIGTERM");
    } catch {
      // Already gone.
    }
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          // Already gone.
        }
        resolve();
      }, 1_000);
      timer.unref();
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
    this.child = undefined;
  }

  private async request(method: string, params: unknown): Promise<unknown> {
    if (!this.child) throw new McpError("server is not running", this.name);
    const id = this.nextId++;
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new McpError(`request timed out: ${method}`, this.name));
      }, this.timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.write({ jsonrpc: "2.0", id, method, params });
    });
  }

  private notify(method: string, params: unknown): void {
    this.write({ jsonrpc: "2.0", method, params });
  }

  private write(message: unknown): void {
    if (!this.child?.stdin.writable) {
      throw new McpError("server stdin is not writable", this.name);
    }
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  private onLine(line: string): void {
    if (!line.trim()) return;
    let message: JsonRpcResponse;
    try {
      message = JSON.parse(line) as JsonRpcResponse;
    } catch {
      return;
    }
    if (typeof message.id !== "number") return;
    const pending = this.pending.get(message.id);
    if (!pending) return;
    this.pending.delete(message.id);
    clearTimeout(pending.timer);
    if (message.error) {
      pending.reject(new McpError(`${message.error.message} (${message.error.code})`, this.name));
    } else {
      pending.resolve(message.result);
    }
  }

  private rejectAll(error: Error): void {
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(error);
      this.pending.delete(id);
    }
  }
}
