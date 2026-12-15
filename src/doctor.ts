import { constants, access, mkdir, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import {
  ConfigError,
  defaultConfigPath,
  loadConfig,
  type Config,
} from "./config.js";
import { createSandboxPlan, sandboxAvailable } from "./sandbox.js";
import { SessionStore, defaultSessionsDir } from "./session/store.js";
import { Workspace } from "./workspace.js";

export type DoctorStatus = "ok" | "warn" | "fail" | "info";

export interface DoctorCheck {
  name: string;
  status: DoctorStatus;
  detail: string;
}

export interface DoctorOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
}

export interface DoctorReport {
  checks: DoctorCheck[];
  ok: boolean;
}

export async function collectDoctorReport(options: DoctorOptions = {}): Promise<DoctorReport> {
  const env = options.env ?? process.env;
  const cwd = resolve(options.cwd ?? process.cwd());
  const checks: DoctorCheck[] = [];
  const add = (name: string, status: DoctorStatus, detail: string) => {
    checks.push({ name, status, detail });
  };

  const nodeVersion = process.versions.node;
  const [major = 0, minor = 0] = nodeVersion.split(".").map(Number);
  add(
    "node",
    major > 22 || (major === 22 && minor >= 6) ? "ok" : "fail",
    `v${nodeVersion}${major > 22 || (major === 22 && minor >= 6) ? "" : " (requires >=22.6)"}`,
  );

  const configPath = defaultConfigPath(env);
  let config: Config | undefined;
  try {
    config = loadConfig({ env });
    if (existsSync(configPath)) {
      const info = await stat(configPath);
      const mode = info.mode & 0o777;
      const modeText = mode.toString(8).padStart(3, "0");
      add(
        "config",
        mode & 0o077 ? "warn" : "ok",
        `${configPath} (mode ${modeText})${mode & 0o077 ? "; prefer chmod 600" : ""}`,
      );
    } else {
      add("config", "warn", `${configPath} not found; using environment/defaults`);
    }
  } catch (error) {
    add("config", "fail", errorMessage(error));
    return { checks, ok: false };
  }

  add(
    "model",
    "info",
    `${config.model} @ ${config.baseUrl} (context ${config.contextWindow})`,
  );
  add(
    "api key",
    config.apiKey ? "ok" : "warn",
    config.apiKey
      ? `configured (${maskKey(config.apiKey)})`
      : "not set; use BYT_API_KEY or config.apiKey",
  );

  try {
    const workspace = new Workspace(cwd);
    await access(workspace.root, constants.W_OK);
    add("workspace", "ok", workspace.root);
  } catch (error) {
    add("workspace", "fail", `${cwd}: ${errorMessage(error)}`);
  }

  const sessionsDir = defaultSessionsDir(env);
  try {
    const store = new SessionStore(sessionsDir);
    await mkdir(store.root, { recursive: true });
    await access(store.root, constants.W_OK);
    add("sessions", "ok", store.root);
  } catch (error) {
    add("sessions", "fail", `${sessionsDir}: ${errorMessage(error)}`);
  }

  const git = spawnSync("git", ["--version"], { stdio: "ignore" });
  if (git.error || git.status !== 0) {
    add("git", "warn", "git not found; git tools and commit workflows unavailable");
  } else {
    add("git", "ok", "available");
  }

  const pdftotext = spawnSync("pdftotext", ["-v"], { stdio: "ignore" });
  if (pdftotext.error || pdftotext.status !== 0) {
    add("pdf", "warn", "pdftotext not found; PDF read unavailable (install poppler)");
  } else {
    add("pdf", "ok", "pdftotext available");
  }

  if (env.BYT_SANDBOX === "off") {
    add("sandbox", "warn", "disabled by BYT_SANDBOX=off");
  } else if (!sandboxAvailable()) {
    add("sandbox", "warn", "OS sandbox unavailable; commands run unsandboxed");
  } else {
    const plan = createSandboxPlan("true", cwd);
    add("sandbox", "ok", plan.kind);
  }

  return { checks, ok: checks.every((check) => check.status !== "fail") };
}

export function formatDoctorReport(report: DoctorReport): string {
  const symbols: Record<DoctorStatus, string> = {
    ok: "✓",
    warn: "!",
    fail: "✗",
    info: "·",
  };
  const lines = ["byt doctor", ""];
  for (const check of report.checks) {
    lines.push(`${symbols[check.status]} ${check.name.padEnd(10)} ${check.detail}`);
  }
  lines.push("");
  lines.push(report.ok ? "no blocking problems found" : "blocking problems found");
  return `${lines.join("\n")}\n`;
}

export async function doctorMain(argv: string[], env: NodeJS.ProcessEnv = process.env): Promise<number> {
  let cwd: string | undefined;
  let json = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      process.stdout.write("Usage: byt doctor [-C|--workspace <dir>] [--json]\n");
      return 0;
    }
    if (arg === "--json") {
      json = true;
      continue;
    }
    if (arg === "-C" || arg === "--workspace") {
      const value = argv[i + 1];
      if (!value) {
        process.stderr.write(`byt doctor: ${arg} requires a directory\n`);
        return 2;
      }
      cwd = value;
      i += 1;
      continue;
    }
    process.stderr.write(`byt doctor: unknown option ${arg}\n`);
    return 2;
  }
  const report = await collectDoctorReport({ cwd, env });
  process.stdout.write(
    json ? `${JSON.stringify(report, null, 2)}\n` : formatDoctorReport(report),
  );
  return report.ok ? 0 : 1;
}

function maskKey(key: string): string {
  if (key.length <= 8) return "***";
  return `${key.slice(0, 3)}…${key.slice(-4)}`;
}

function errorMessage(error: unknown): string {
  if (error instanceof ConfigError) return error.message;
  return error instanceof Error ? error.message : String(error);
}
