import type { ConfigOverrides } from "./config.js";
import type { PermissionMode } from "./permissions.js";

export const HELP = `byt — a minimal agent harness

Usage:
  byt [options] <prompt>
  byt [options]                 Interactive chat (TTY, no prompt)
  byt --tui [options]           Full-screen TUI
  echo "prompt" | byt [options]
  byt eval [options]
  byt serve [options]
  byt mcp-serve [options]
  byt skills <list|drafts|diff|approve|reject> [-C <dir>] [--json]
  byt learn [-C <dir>] [--dry-run] [--min-runs <n>]
  byt doctor [-C|--workspace <dir>] [--json]
  byt init [--base-url <url>] [--model <name>] [--api-key <key>] [--force]
  byt export [options] <id> | --latest
  byt sessions [options]            List recent sessions
  byt memory <list|add|search|remove> [options]
  byt acp [options]                 Agent Client Protocol server (stdio)
  byt undo [options]                Revert the last file-changing tool call
  byt commands [-C <dir>] [--json]   List custom prompt commands
  byt hooks [list] [-C <dir>] [--json] Inspect tool hooks

Options:
  -m, --model <name>       Model name (default: gpt-4o-mini)
      --provider <name>    API flavor: openai (default) or anthropic
      --base-url <url>     OpenAI-compatible API base URL
      --api-key <key>      API key (prefer BYT_API_KEY)
      --system <text>      System prompt
      --image <path>       Attach an image (PNG/JPEG/WebP/GIF, repeatable)
      --max-tokens <n>     Maximum output tokens
      --temperature <n>    Sampling temperature, 0-2
  -C, --workspace <dir>    Workspace root (default: current directory)
      --read-only          Deny tools that modify files or run commands
      --plan               Read-only planning mode: no writes or commands
      --yolo               Allow every tool without asking
      --allow <pattern>    Auto-allow a tool/permission key (repeatable)
      --plugin <path>      Load a tool plugin module (repeatable)
      --lsp <ext=cmd>      Enable a language server for an extension (repeatable)
      --mcp <name=cmd>     Start an MCP stdio server (repeatable)
      --mcp-config <file>  JSON file with an "mcpServers" object
      --max-turns <n>      Maximum model turns (default 50)
      --max-total-tokens <n> Stop before a new turn after this cumulative token budget
      --context-window <n> Context window in tokens (default: 128000)
      --trace <file>       Append a JSONL trace of the run
      --continue           Resume the latest interrupted run (continue with a prompt)
      --resume <id>        Resume an interrupted run (continue a session with a prompt)
      --no-session         Do not persist this run
      --replay <file>      Replay a JSONL trace without calling a model
      --json               Machine-readable JSON result (implies print mode)
      --jsonl              One JSON event per line, plus a final summary (implies print mode)
      --no-sandbox         Disable the OS command sandbox (dangerous)
      --no-auto-learn      Disable post-run skill learning
      --allow-workspace-hooks  Trust .byt/hooks.json in the workspace
  -p, --print              Print mode (no interactive chrome, no prompts)
      --tui                Full-screen terminal UI (TTY)
  -h, --help               Show this help
  -v, --version            Show version

Environment:
  BYT_API_KEY, BYT_BASE_URL, BYT_MODEL, BYT_PROVIDER, BYT_SYSTEM_PROMPT,
  BYT_MAX_TOKENS, BYT_MAX_TOTAL_TOKENS, BYT_TEMPERATURE, BYT_CONTEXT_WINDOW,
  BYT_CONFIG_PATH,
  BYT_SESSIONS_DIR

Config file:
  ~/.byt-harness/config.json
`;

export interface RunArgs {
  kind: "run";
  prompt: string | undefined;
  print: boolean;
  overrides: ConfigOverrides;
  workspace?: string;
  permissionMode?: PermissionMode;
  allow: string[];
  images: string[];
  maxTurns?: number;
  maxTotalTokens?: number;
  trace?: string;
  continueSession: boolean;
  resume?: string;
  noSession: boolean;
  contextWindow?: number;
  json: boolean;
  jsonl: boolean;
  tui: boolean;
  plugins: string[];
  lsp: string[];
  mcp: string[];
  mcpConfig?: string;
  noSandbox: boolean;
  noAutoLearn: boolean;
  allowWorkspaceHooks: boolean;
}

export type ParsedArgs =
  | RunArgs
  | { kind: "help" }
  | { kind: "version" }
  | { kind: "replay"; file: string }
  | { kind: "error"; message: string };

export function parseArgs(argv: string[]): ParsedArgs {
  const overrides: ConfigOverrides = {};
  const positionals: string[] = [];
  const allow: string[] = [];
  const images: string[] = [];
  let print = false;
  let workspace: string | undefined;
  let permissionMode: PermissionMode | undefined;
  let maxTurns: number | undefined;
  let maxTotalTokens: number | undefined;
  let trace: string | undefined;
  let continueSession = false;
  let resume: string | undefined;
  let noSession = false;
  let contextWindow: number | undefined;
  let replay: string | undefined;
  let json = false;
  let jsonl = false;
  let tui = false;
  const plugins: string[] = [];
  const lsp: string[] = [];
  const mcp: string[] = [];
  let mcpConfig: string | undefined;
  let noSandbox = false;
  let noAutoLearn = false;
  let allowWorkspaceHooks = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (!arg.startsWith("-") || arg === "-") {
      positionals.push(arg);
      continue;
    }

    const eq = arg.indexOf("=");
    const flag = eq === -1 ? arg : arg.slice(0, eq);
    const inlineValue = eq === -1 ? undefined : arg.slice(eq + 1);

    const takeValue = (): string | null => {
      if (inlineValue !== undefined) return inlineValue;
      const next = argv[i + 1];
      if (next === undefined) return null;
      i += 1;
      return next;
    };

    switch (flag) {
      case "-h":
      case "--help":
        return { kind: "help" };
      case "-v":
      case "--version":
        return { kind: "version" };
      case "-p":
      case "--print":
        print = true;
        break;
      case "--tui":
        tui = true;
        break;
      case "-m":
      case "--model": {
        const value = takeValue();
        if (value === null) return { kind: "error", message: `Missing value for ${flag}` };
        overrides.model = value;
        break;
      }
      case "--provider": {
        const value = takeValue();
        if (value === null) return { kind: "error", message: `Missing value for ${flag}` };
        if (value !== "openai" && value !== "anthropic") {
          return { kind: "error", message: `--provider must be openai or anthropic, got "${value}"` };
        }
        overrides.provider = value;
        break;
      }
      case "--base-url": {
        const value = takeValue();
        if (value === null) return { kind: "error", message: `Missing value for ${flag}` };
        overrides.baseUrl = value;
        break;
      }
      case "--api-key": {
        const value = takeValue();
        if (value === null) return { kind: "error", message: `Missing value for ${flag}` };
        overrides.apiKey = value;
        break;
      }
      case "--system": {
        const value = takeValue();
        if (value === null) return { kind: "error", message: `Missing value for ${flag}` };
        overrides.systemPrompt = value;
        break;
      }
      case "--max-tokens": {
        const value = takeValue();
        if (value === null) return { kind: "error", message: `Missing value for ${flag}` };
        const parsed = Number(value);
        if (!Number.isInteger(parsed) || parsed <= 0) {
          return { kind: "error", message: `--max-tokens must be a positive integer, got "${value}"` };
        }
        overrides.maxTokens = parsed;
        break;
      }
      case "--temperature": {
        const value = takeValue();
        if (value === null) return { kind: "error", message: `Missing value for ${flag}` };
        const parsed = Number(value);
        if (!Number.isFinite(parsed) || parsed < 0 || parsed > 2) {
          return { kind: "error", message: `--temperature must be between 0 and 2, got "${value}"` };
        }
        overrides.temperature = parsed;
        break;
      }
      case "-C":
      case "--workspace": {
        const value = takeValue();
        if (value === null) return { kind: "error", message: `Missing value for ${flag}` };
        if (value.trim() === "") return { kind: "error", message: `${flag} must not be empty` };
        workspace = value;
        break;
      }
      case "--read-only":
        if (permissionMode === "yolo" || permissionMode === "plan") {
          return { kind: "error", message: "--read-only cannot be combined with --yolo or --plan" };
        }
        permissionMode = "read-only";
        break;
      case "--plan":
        if (permissionMode !== undefined && permissionMode !== "plan") {
          return { kind: "error", message: "--plan cannot be combined with --read-only or --yolo" };
        }
        permissionMode = "plan";
        break;
      case "--yolo":
        if (permissionMode === "read-only" || permissionMode === "plan") {
          return { kind: "error", message: "--yolo cannot be combined with --read-only or --plan" };
        }
        permissionMode = "yolo";
        break;
      case "--allow": {
        const value = takeValue();
        if (value === null) return { kind: "error", message: `Missing value for ${flag}` };
        if (value.trim() === "") return { kind: "error", message: "--allow must not be empty" };
        allow.push(value);
        break;
      }
      case "--image": {
        const value = takeValue();
        if (value === null) return { kind: "error", message: `Missing value for ${flag}` };
        if (value.trim() === "") return { kind: "error", message: "--image must not be empty" };
        images.push(value);
        break;
      }
      case "--max-turns": {
        const value = takeValue();
        if (value === null) return { kind: "error", message: `Missing value for ${flag}` };
        const parsed = Number(value);
        if (!Number.isInteger(parsed) || parsed <= 0) {
          return { kind: "error", message: `--max-turns must be a positive integer, got "${value}"` };
        }
        maxTurns = parsed;
        break;
      }
      case "--max-total-tokens": {
        const value = takeValue();
        if (value === null) return { kind: "error", message: `Missing value for ${flag}` };
        const parsed = Number(value);
        if (!Number.isInteger(parsed) || parsed <= 0) {
          return {
            kind: "error",
            message: `--max-total-tokens must be a positive integer, got "${value}"`,
          };
        }
        maxTotalTokens = parsed;
        break;
      }
      case "--trace": {
        const value = takeValue();
        if (value === null) return { kind: "error", message: `Missing value for ${flag}` };
        if (value.trim() === "") return { kind: "error", message: "--trace must not be empty" };
        trace = value;
        break;
      }
      case "--context-window": {
        const value = takeValue();
        if (value === null) return { kind: "error", message: `Missing value for ${flag}` };
        const parsed = Number(value);
        if (!Number.isInteger(parsed) || parsed <= 0) {
          return { kind: "error", message: `--context-window must be a positive integer, got "${value}"` };
        }
        contextWindow = parsed;
        break;
      }
      case "--continue":
        continueSession = true;
        break;
      case "--resume": {
        const value = takeValue();
        if (value === null) return { kind: "error", message: `Missing value for ${flag}` };
        if (value.trim() === "") return { kind: "error", message: "--resume must not be empty" };
        resume = value;
        break;
      }
      case "--no-session":
        noSession = true;
        break;
      case "--replay": {
        const value = takeValue();
        if (value === null) return { kind: "error", message: `Missing value for ${flag}` };
        if (value.trim() === "") return { kind: "error", message: "--replay must not be empty" };
        replay = value;
        break;
      }
      case "--json":
        json = true;
        break;
      case "--jsonl":
        jsonl = true;
        print = true;
        break;
      case "--no-sandbox":
        noSandbox = true;
        break;
      case "--no-auto-learn":
        noAutoLearn = true;
        break;
      case "--allow-workspace-hooks":
        allowWorkspaceHooks = true;
        break;
      case "--plugin": {
        const value = takeValue();
        if (value === null) return { kind: "error", message: `Missing value for ${flag}` };
        if (value.trim() === "") return { kind: "error", message: "--plugin must not be empty" };
        plugins.push(value);
        break;
      }
      case "--lsp": {
        const value = takeValue();
        if (value === null) return { kind: "error", message: `Missing value for ${flag}` };
        if (value.trim() === "") return { kind: "error", message: "--lsp must not be empty" };
        lsp.push(value);
        break;
      }
      case "--mcp": {
        const value = takeValue();
        if (value === null) return { kind: "error", message: `Missing value for ${flag}` };
        if (value.trim() === "") return { kind: "error", message: "--mcp must not be empty" };
        mcp.push(value);
        break;
      }
      case "--mcp-config": {
        const value = takeValue();
        if (value === null) return { kind: "error", message: `Missing value for ${flag}` };
        if (value.trim() === "") return { kind: "error", message: "--mcp-config must not be empty" };
        mcpConfig = value;
        break;
      }
      default:
        return { kind: "error", message: `Unknown option: ${flag}` };
    }
  }

  if (resume !== undefined && continueSession) {
    return { kind: "error", message: "--resume and --continue cannot be combined" };
  }
  if (noSession && (resume !== undefined || continueSession)) {
    return { kind: "error", message: "--no-session cannot be combined with --resume or --continue" };
  }
  if (json && jsonl) {
    return { kind: "error", message: "--json cannot be combined with --jsonl" };
  }
  if (jsonl && replay !== undefined) {
    return { kind: "error", message: "--jsonl cannot be combined with --replay" };
  }
  if (tui && (print || json)) {
    return { kind: "error", message: "--tui cannot be combined with --print or --json" };
  }
  if (tui && replay !== undefined) {
    return { kind: "error", message: "--tui cannot be combined with --replay" };
  }
  if (replay !== undefined) {
    if (positionals.length > 0 || resume !== undefined || continueSession) {
      return { kind: "error", message: "--replay cannot be combined with a prompt, --resume, or --continue" };
    }
    if (json) return { kind: "error", message: "--json cannot be combined with --replay" };
    return { kind: "replay", file: replay };
  }

  return {
    kind: "run",
    prompt: positionals.length > 0 ? positionals.join(" ") : undefined,
    print,
    overrides,
    workspace,
    permissionMode,
    allow,
    images,
    maxTurns,
    maxTotalTokens,
    trace,
    continueSession,
    resume,
    noSession,
    contextWindow,
    json,
    jsonl,
    tui,
    plugins,
    lsp,
    mcp,
    mcpConfig,
    noSandbox,
    noAutoLearn,
    allowWorkspaceHooks,
  };
}
