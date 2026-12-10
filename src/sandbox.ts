import { existsSync, realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";

export interface SandboxOptions {
  /** Allow outbound/inbound network. Default false. */
  network?: boolean;
  /** Additional paths to expose read-only. */
  readablePaths?: string[];
  /** Additional paths to expose writable. */
  writablePaths?: string[];
}

export interface SandboxPlan {
  kind: "seatbelt" | "bwrap" | "none";
  command: string;
  args: string[];
  /** Non-fatal explanation, e.g. why no sandbox is active. */
  warning?: string;
}

const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

export function sandboxAvailable(): boolean {
  if (process.env.BYT_SANDBOX === "off") return false;
  if (process.platform === "darwin") return existsSync(SANDBOX_EXEC);
  if (process.platform === "linux") return which("bwrap") !== undefined;
  return false;
}

export function createSandboxPlan(
  command: string,
  cwd: string,
  options: SandboxOptions = {},
): SandboxPlan {
  if (process.env.BYT_SANDBOX === "off") {
    return {
      kind: "none",
      command: "/bin/sh",
      args: ["-c", command],
      warning: "sandbox disabled by BYT_SANDBOX=off",
    };
  }
  if (process.platform === "darwin" && existsSync(SANDBOX_EXEC)) {
    const profile = buildSeatbeltProfile(cwd, options);
    return {
      kind: "seatbelt",
      command: SANDBOX_EXEC,
      args: ["-p", profile, "/bin/sh", "-c", command],
    };
  }
  if (process.platform === "linux") {
    const bwrap = which("bwrap");
    if (bwrap) {
      const args = [
        "--ro-bind", "/", "/",
        "--bind", cwd, cwd,
        "--chdir", cwd,
        "--die-with-parent",
        ...(options.network ? [] : ["--unshare-net"]),
        "--",
        "/bin/sh",
        "-c",
        command,
      ];
      return { kind: "bwrap", command: bwrap, args };
    }
  }
  return {
    kind: "none",
    command: "/bin/sh",
    args: ["-c", command],
    warning:
      process.platform === "darwin"
        ? "sandbox-exec is unavailable"
        : "bwrap is unavailable; command runs without OS isolation",
  };
}

function buildSeatbeltProfile(cwd: string, options: SandboxOptions): string {
  const home = safeRealpath(homedir());
  const workspace = safeRealpath(cwd);
  const temp = safeRealpath(tmpdir());
  const readPaths = new Set<string>([
    "/usr",
    "/bin",
    "/sbin",
    "/System",
    "/Library",
    "/opt",
    "/etc",
    "/private",
    "/private/etc",
    "/private/var",
    "/var",
    "/dev",
    "/private/tmp",
    "/tmp",
    workspace,
    temp,
    home,
    ...(process.env.PATH ?? "")
      .split(delimiter)
      .filter(Boolean)
      .map(safeRealpath),
    ...(options.readablePaths ?? []).map(safeRealpath),
  ]);
  const writePaths = new Set<string>([
    workspace,
    temp,
    "/private/tmp",
    "/tmp",
    join(home, ".npm"),
    join(home, ".cache"),
    join(home, ".local", "share", "pnpm"),
    join(home, ".bun", "install", "cache"),
    join(home, "Library", "Caches"),
    ...(options.writablePaths ?? []).map(safeRealpath),
  ]);

  const lines = [
    "(version 1)",
    "(deny default)",
    "(allow process*)",
    "(allow sysctl-read)",
    "(allow mach-lookup)",
    "(allow ipc-posix-shm)",
    `(allow file-read* ${paths(readPaths)} (literal "/"))`,
    // Home contents stay private; metadata is enough for getcwd/stat.
    `(allow file-read-metadata (subpath ${sexp(home)}))`,
    ...sensitiveHomePaths(home).map((path) => `(deny file-read* (subpath ${sexp(path)}))`),
    `(allow file-write* ${paths(writePaths)} ${["/dev/null", "/dev/stdout", "/dev/stderr", "/dev/tty"].map((p) => `(literal ${sexp(p)})`).join(" ")})`,
    options.network ? "(allow network*)" : "(deny network*)",
  ];
  return lines.join("\n");
}

function sensitiveHomePaths(home: string): string[] {
  return [
    ".ssh",
    ".aws",
    ".gnupg",
    ".kube",
    ".docker",
    ".netrc",
    ".git-credentials",
    ".npmrc",
    ".pypirc",
    ".config/gh",
    ".config/gcloud",
    ".config/opencode",
    "Library/Keychains",
    "Library/Messages",
    "Library/Mail",
    "Library/Safari",
  ].map((relative) => join(home, relative));
}

function paths(values: Set<string>): string {
  return [...values].filter((path) => path !== "/").map((path) => `(subpath ${sexp(path)})`).join(" ");
}

function sexp(value: string): string {
  return `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}

function safeRealpath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

function which(name: string): string | undefined {
  for (const directory of (process.env.PATH ?? "").split(delimiter)) {
    if (!directory) continue;
    const candidate = join(directory, name);
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}
