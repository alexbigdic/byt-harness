export type PermissionMode = "read-only" | "plan" | "ask" | "allowlist" | "yolo";

export type Approval = "allow" | "always" | "deny";

export interface PermissionRequest {
  tool: string;
  readOnly: boolean;
  /** Allowlist key, e.g. "run_command:pnpm test" or "write_file:src/a.ts". */
  key: string;
  input: unknown;
  /** Human-readable preview shown to the user. */
  summary: string;
}

export interface PermissionDecision {
  allowed: boolean;
  reason: string;
  source: "mode" | "allowlist" | "user" | "non-interactive" | "denied";
}

export type Approver = (request: PermissionRequest) => Promise<Approval>;

export interface PermissionGateOptions {
  mode: PermissionMode;
  allowPatterns?: string[];
  approver?: Approver;
}

export class PermissionGate {
  private readonly mode: PermissionMode;
  private readonly allowPatterns: string[];
  private readonly exactKeys = new Set<string>();
  private approver: Approver | undefined;

  get permissionMode(): PermissionMode {
    return this.mode;
  }

  constructor(options: PermissionGateOptions) {
    this.mode = options.mode;
    this.allowPatterns = [...(options.allowPatterns ?? [])];
    this.approver = options.approver;
  }

  /** Replace the interactive approver, e.g. when a server routes prompts to a client. */
  setApprover(approver: Approver | undefined): void {
    this.approver = approver;
  }

  async check(request: PermissionRequest): Promise<PermissionDecision> {
    if (request.readOnly) {
      return { allowed: true, reason: "read-only tool", source: "mode" };
    }
    if (this.mode === "yolo") {
      return { allowed: true, reason: "yolo mode", source: "mode" };
    }
    if (this.mode === "plan") {
      if (request.readOnly) {
        return { allowed: true, reason: "plan mode: read-only tool", source: "mode" };
      }
      return {
        allowed: false,
        reason: "plan mode: writes and commands are disabled",
        source: "mode",
      };
    }
    if (this.mode === "read-only") {
      return {
        allowed: false,
        reason: "read-only mode forbids modifying tools",
        source: "mode",
      };
    }
    if (this.matchesAllowlist(request)) {
      return { allowed: true, reason: "allowlist match", source: "allowlist" };
    }
    if (!this.approver) {
      return {
        allowed: false,
        reason:
          "approval required but stdin is not interactive; " +
          "rerun with --yolo or --allow <pattern>",
        source: "non-interactive",
      };
    }
    const approval = await this.approver(request);
    if (approval === "always") {
      this.exactKeys.add(request.key);
      return { allowed: true, reason: "approved for this session", source: "user" };
    }
    if (approval === "allow") {
      return { allowed: true, reason: "approved", source: "user" };
    }
    return { allowed: false, reason: "denied by user", source: "denied" };
  }

  private matchesAllowlist(request: PermissionRequest): boolean {
    if (this.exactKeys.has(request.key)) return true;
    return this.allowPatterns.some(
      (pattern) => globMatch(pattern, request.key) || globMatch(pattern, request.tool),
    );
  }
}

function globMatch(pattern: string, value: string): boolean {
  const source = pattern
    .split("*")
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${source}$`).test(value);
}
