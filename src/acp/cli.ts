import { ConfigError, loadConfig, requireApiKeyForRemote } from "../config.js";
import { Harness } from "../harness.js";
import { PermissionGate, type PermissionMode } from "../permissions.js";
import { createProvider } from "../providers/index.js";
import { createDefaultRegistry } from "../tools/index.js";
import { discoverSkills } from "../skills.js";
import { Workspace, WorkspaceError } from "../workspace.js";
import { AcpServer } from "./server.js";

const ACP_HELP = `byt acp — Agent Client Protocol server (stdio)

Usage:
  byt acp [options]

Options:
  -C, --workspace <dir>    Workspace root (default: current directory)
  -m, --model <name>       Model name
      --provider <name>    API flavor: openai (default) or anthropic
      --base-url <url>     API base URL
      --api-key <key>      API key (prefer BYT_API_KEY)
      --read-only          Deny writes (default)
      --ask                Ask before modifying tools (no approver here: denies)
      --yolo               Allow every tool (only for trusted local use)
      --allow <pattern>    Auto-allow a permission key (repeatable)
      --max-turns <n>      Maximum model turns per prompt
  -h, --help               Show this help

Speaks JSON-RPC 2.0 over newline-delimited JSON on stdin/stdout, so editors
such as Zed can drive it as an agent.
`;

export async function acpMain(argv: string[]): Promise<number> {
  let workspaceArg: string | undefined;
  const overrides: { model?: string; baseUrl?: string; apiKey?: string; provider?: "openai" | "anthropic" } = {};
  let permissionMode: PermissionMode = "read-only";
  const allow: string[] = [];
  let maxTurns: number | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "-h" || arg === "--help") {
      process.stdout.write(ACP_HELP);
      return 0;
    }
    const take = (): string | null => {
      const next = argv[i + 1];
      if (next === undefined) return null;
      i += 1;
      return next;
    };
    switch (arg) {
      case "-C":
      case "--workspace": {
        const value = take();
        if (value === null) return usageError(`${arg} requires a directory`);
        workspaceArg = value;
        break;
      }
      case "-m":
      case "--model": {
        const value = take();
        if (value === null) return usageError(`${arg} requires a value`);
        overrides.model = value;
        break;
      }
      case "--provider": {
        const value = take();
        if (value !== "openai" && value !== "anthropic") {
          return usageError("--provider must be openai or anthropic");
        }
        overrides.provider = value;
        break;
      }
      case "--base-url": {
        const value = take();
        if (value === null) return usageError("--base-url requires a value");
        overrides.baseUrl = value;
        break;
      }
      case "--api-key": {
        const value = take();
        if (value === null) return usageError("--api-key requires a value");
        overrides.apiKey = value;
        break;
      }
      case "--read-only":
        permissionMode = "read-only";
        break;
      case "--ask":
        permissionMode = "ask";
        break;
      case "--yolo":
        permissionMode = "yolo";
        break;
      case "--allow": {
        const value = take();
        if (value === null) return usageError("--allow requires a pattern");
        allow.push(value);
        break;
      }
      case "--max-turns": {
        const value = take();
        if (value === null || !/^\d+$/.test(value) || Number(value) < 1) {
          return usageError("--max-turns must be a positive integer");
        }
        maxTurns = Number(value);
        break;
      }
      default:
        return usageError(`unknown option: ${arg}`);
    }
  }

  let config;
  let workspace: Workspace;
  try {
    config = loadConfig({ overrides });
    requireApiKeyForRemote(config);
    workspace = new Workspace(workspaceArg ?? process.cwd());
  } catch (error) {
    process.stderr.write(`byt acp: ${error instanceof Error ? error.message : String(error)}\n`);
    return error instanceof ConfigError || error instanceof WorkspaceError ? 2 : 1;
  }

  const discovered = await discoverSkills({ workspace: workspace.root });
  for (const warning of discovered.warnings) process.stderr.write(`byt acp: skill warning: ${warning}\n`);
  const provider = createProvider({
    kind: config.provider,
    baseUrl: config.baseUrl,
    apiKey: config.apiKey,
  });
  const harness = new Harness({
    provider,
    model: config.model,
    workspace,
    registry: createDefaultRegistry(discovered.skills),
    permission: new PermissionGate({ mode: permissionMode, allowPatterns: allow }),
    contextWindow: config.contextWindow,
    maxTokens: config.maxTokens,
    temperature: config.temperature,
  });

  await new AcpServer({
    harness,
    input: process.stdin,
    output: process.stdout,
    ...(maxTurns === undefined ? {} : { maxTurns }),
  }).run();
  return 0;
}

function usageError(message: string): number {
  process.stderr.write(`byt acp: ${message}\nTry 'byt acp --help'.\n`);
  return 2;
}
