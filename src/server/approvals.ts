import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { ServerResponse } from "node:http";
import type { Approval, PermissionRequest } from "../permissions.js";

interface PendingApproval {
  response: ServerResponse;
  resolve: (approval: Approval) => void;
  timer: NodeJS.Timeout;
}

export interface ApprovalBrokerOptions {
  /** Requests resolve as denied after this long (default 120s). */
  timeoutMs?: number;
}

/**
 * Bridges tool-permission requests from an agent run to the SSE client that
 * started it. Runs are tracked with AsyncLocalStorage so concurrent sessions
 * never receive each other's prompts.
 */
export class ApprovalBroker {
  private readonly storage = new AsyncLocalStorage<ServerResponse>();
  private readonly pending = new Map<string, PendingApproval>();
  private readonly timeoutMs: number;

  constructor(options: ApprovalBrokerOptions = {}) {
    this.timeoutMs = options.timeoutMs ?? 120_000;
  }

  /** Run `fn` with approval requests routed to `response`. */
  run<T>(response: ServerResponse, fn: () => Promise<T>): Promise<T> {
    return this.storage.run(response, fn);
  }

  /** PermissionGate approver: emit an SSE event and wait for the client. */
  request = (request: PermissionRequest): Promise<Approval> => {
    const response = this.storage.getStore();
    if (!response || response.writableEnded) return Promise.resolve("deny");
    const id = randomUUID();
    return new Promise<Approval>((resolve) => {
      // Deliberately not unref'd: a pending approval must be settled by the
      // timeout even when nothing else keeps the event loop alive.
      const timer = setTimeout(() => this.settle(id, "deny"), this.timeoutMs);
      this.pending.set(id, { response, resolve, timer });
      writeSseEvent(response, "approval", {
        id,
        tool: request.tool,
        key: request.key,
        summary: request.summary,
        readOnly: request.readOnly,
      });
    });
  };

  /** Resolve one pending request; false when the id is unknown or expired. */
  resolve(id: string, approval: Approval): boolean {
    if (!this.pending.has(id)) return false;
    this.settle(id, approval);
    return true;
  }

  /** Deny everything still waiting on a response (client disconnected). */
  denyFor(response: ServerResponse): void {
    for (const [id, entry] of [...this.pending.entries()]) {
      if (entry.response === response) this.settle(id, "deny");
    }
  }

  get size(): number {
    return this.pending.size;
  }

  private settle(id: string, approval: Approval): void {
    const entry = this.pending.get(id);
    if (!entry) return;
    this.pending.delete(id);
    clearTimeout(entry.timer);
    entry.resolve(approval);
  }
}

/** Write one Server-Sent Event; shared by the HTTP app and the broker. */
export function writeSseEvent(response: ServerResponse, event: string, data: unknown): void {
  if (response.writableEnded) return;
  response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}
