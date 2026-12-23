import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { ConfigError, loadConfig, requireApiKeyForRemote } from "../config.js";
import { Harness } from "../harness.js";
import { buildSystemPrompt } from "../agent/prompt.js";
import { PermissionGate, type PermissionMode } from "../permissions.js";
import { createProvider } from "../providers/index.js";
import { SessionStore } from "../session/store.js";
import { createDefaultRegistry } from "../tools/index.js";
import { registerToolPlugins } from "../tools/plugin.js";
import { parseLspServers } from "../lsp/servers.js";
import { discoverSkills } from "../skills.js";
import { Workspace, WorkspaceError } from "../workspace.js";
import { createBytServer } from "./app.js";
import { HookRunner, loadHooks } from "../hooks.js";
import { ApprovalBroker } from "./approvals.js";

export const SERVE_HELP = `byt serve — local HTTP API + web UI

Usage:
  byt serve [options]

Options:
      --host <host>        Bind host (default: 127.0.0.1)
      --port <n>           Port (default: 8787; 0 picks a free port)
  -C, --workspace <dir>    Workspace root (default: current directory)
  -m, --model <name>       Model name
      --base-url <url>     OpenAI-compatible API base URL
      --api-key <key>      API key (prefer BYT_API_KEY)
      --ask                Ask the web UI before each modifying tool call
      --read-only          Deny writes (default)
      --plan               Plan mode
      --yolo               Allow every tool (only for trusted local use)
      --allow <pattern>    Auto-allow a permission key (repeatable)
      --plugin <path>      Load a tool plugin module (repeatable)
      --lsp <ext=cmd>      Enable a language server for an extension (repeatable)
      --token <token>      Require a bearer token for /api/* (or BYT_SERVER_TOKEN)
      --no-approvals       Deny tools that need approval instead of prompting the web UI
      --no-session         Disable session persistence
      --max-turns <n>      Maximum model turns
      --context-window <n> Context window in tokens
      --no-sandbox         Disable the OS command sandbox (dangerous)
  -h, --help               Show this help

Without --token, only loopback binds are allowed. Non-loopback binds require a
token; the Web UI prompts for it and keeps it in sessionStorage.
`;

export async function serveMain(argv: string[]): Promise<number> {
  let host = "127.0.0.1";
  let port = 8787;
  let workspaceArg: string | undefined;
  const overrides: { model?: string; baseUrl?: string; apiKey?: string } = {};
  let permissionMode: PermissionMode = "read-only";
  const allow: string[] = [];
  let noSession = false;
  let maxTurns: number | undefined;
  let contextWindow: number | undefined;
  const plugins: string[] = [];
  const lsp: string[] = [];
  let token = process.env.BYT_SERVER_TOKEN;
  let approvals = true;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "-h" || arg === "--help") {
      process.stdout.write(SERVE_HELP);
      return 0;
    }
    const equals = arg.indexOf("=");
    const flag = equals === -1 ? arg : arg.slice(0, equals);
    const inline = equals === -1 ? undefined : arg.slice(equals + 1);
    const take = (): string | null => {
      if (inline !== undefined) return inline;
      const next = argv[i + 1];
      if (next === undefined) return null;
      i += 1;
      return next;
    };
    switch (flag) {
      case "--host": {
        const value = take();
        if (value === null || value.trim() === "") return usageError("--host needs a value");
        host = value;
        break;
      }
      case "--port": {
        const value = take();
        const parsed = value === null ? NaN : Number(value);
        if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
          return usageError(`--port must be 0-65535, got "${value ?? ""}"`);
        }
        port = parsed;
        break;
      }
      case "-C":
      case "--workspace": {
        const value = take();
        if (value === null || value.trim() === "") return usageError(`${flag} needs a value`);
        workspaceArg = value;
        break;
      }
      case "-m":
      case "--model": {
        const value = take();
        if (value === null || value.trim() === "") return usageError(`${flag} needs a value`);
        overrides.model = value;
        break;
      }
      case "--base-url": {
        const value = take();
        if (value === null || value.trim() === "") return usageError(`${flag} needs a value`);
        overrides.baseUrl = value;
        break;
      }
      case "--api-key": {
        const value = take();
        if (value === null || value.trim() === "") return usageError(`${flag} needs a value`);
        overrides.apiKey = value;
        break;
      }
      case "--ask":
        permissionMode = "ask";
        break;
      case "--read-only":
        permissionMode = "read-only";
        break;
      case "--plan":
        permissionMode = "plan";
        break;
      case "--yolo":
        permissionMode = "yolo";
        break;
      case "--allow": {
        const value = take();
        if (value === null || value.trim() === "") return usageError("--allow needs a value");
        allow.push(value);
        break;
      }
      case "--token": {
        const value = take();
        if (value === null || value.trim() === "") return usageError("--token needs a value");
        token = value;
        break;
      }
      case "--no-session":
        noSession = true;
        break;
      case "--no-approvals":
        approvals = false;
        break;
      case "--no-sandbox":
        process.env.BYT_SANDBOX = "off";
        break;
      case "--plugin": {
        const value = take();
        if (value === null || value.trim() === "") return usageError("--plugin needs a value");
        plugins.push(value);
        break;
      }
      case "--lsp": {
        const value = take();
        if (value === null || value.trim() === "") return usageError("--lsp needs a value");
        lsp.push(value);
        break;
      }
      case "--max-turns": {
        const value = take();
        const parsed = value === null ? NaN : Number(value);
        if (!Number.isInteger(parsed) || parsed <= 0) return usageError("--max-turns must be a positive integer");
        maxTurns = parsed;
        break;
      }
      case "--context-window": {
        const value = take();
        const parsed = value === null ? NaN : Number(value);
        if (!Number.isInteger(parsed) || parsed <= 0) return usageError("--context-window must be a positive integer");
        contextWindow = parsed;
        break;
      }
      default:
        return usageError(`unknown option: ${flag}`);
    }
  }

  const loopback = host === "127.0.0.1" || host === "localhost" || host === "::1";
  if (!loopback && !token) {
    return usageError("binding to a non-loopback host requires --token (or BYT_SERVER_TOKEN)");
  }

  let config;
  try {
    config = loadConfig({ overrides });
    requireApiKeyForRemote(config);
  } catch (error) {
    process.stderr.write(`byt: ${messageOf(error)}\n`);
    return error instanceof ConfigError ? 2 : 1;
  }

  let workspace: Workspace;
  try {
    workspace = new Workspace(workspaceArg ?? process.cwd());
  } catch (error) {
    if (error instanceof WorkspaceError) {
      process.stderr.write(`byt: ${error.message}\n`);
      return 2;
    }
    throw error;
  }

  const loadedHooks = await loadHooks({ workspace: workspace.root });
  for (const warning of loadedHooks.warnings) process.stderr.write(`byt serve: hook warning: ${warning}\n`);
  const sessionStore = noSession ? null : new SessionStore();
  const discoveredSkills = await discoverSkills({ workspace: workspace.root });
  for (const warning of discoveredSkills.warnings) {
    process.stderr.write(`byt: skill warning: ${warning}\n`);
  }
  const registry = createDefaultRegistry(discoveredSkills.skills);
  if (plugins.length > 0) {
    try {
      await registerToolPlugins(registry, plugins);
    } catch (error) {
      process.stderr.write(`byt serve: ${messageOf(error)}\n`);
      return 2;
    }
  }
  let lspServers;
  try {
    lspServers = parseLspServers(lsp);
  } catch (error) {
    process.stderr.write(`byt serve: ${messageOf(error)}\n`);
    return 2;
  }
  const gate = new PermissionGate({ mode: permissionMode, allowPatterns: allow });
  const provider = createProvider({
    kind: config.provider,
    baseUrl: config.baseUrl,
    apiKey: config.apiKey,
    sessionId: randomUUID(),
    maxTokens: config.maxTokens,
  });
  const harness = new Harness({
    provider,
    model: config.model,
    workspace,
    registry,
    permission: gate,
    systemPrompt: buildSystemPrompt({
      workspace: workspace.root,
      mode: permissionMode,
      skills: discoveredSkills.skills,
    }),
    sessionStore,
    lspServers,
    hooks: new HookRunner(loadedHooks, { workspace: workspace.root }),
    skillAutoLearn: {
      enabled: config.skillAutoLearn !== false,
      threshold: config.skillAutoApproveThreshold ?? 0.7,
    },
    maxTurns,
    contextWindow: contextWindow ?? config.contextWindow,
    maxTokens: config.maxTokens,
    temperature: config.temperature,
  });
  const broker = approvals ? new ApprovalBroker() : undefined;
  const server = createBytServer({ harness, sessionStore, token, broker, pricing: config.pricing });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address() as AddressInfo;
  const displayHost = address.family === "IPv6" ? `[${address.address}]` : address.address;
  process.stdout.write(`byt serve listening on http://${displayHost}:${address.port}\n`);
  process.stdout.write(`workspace: ${workspace.root}\npermission: ${permissionMode}\nauth: ${token ? "bearer token" : "none (loopback)"}\n`);

  await new Promise<void>((resolve) => {
    const shutdown = (): void => {
      process.off("SIGINT", shutdown);
      process.off("SIGTERM", shutdown);
      server.close(() => resolve());
    };
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  });
  return 0;
}

function usageError(message: string): number {
  process.stderr.write(`byt serve: ${message}\nTry 'byt serve --help'.\n`);
  return 2;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
