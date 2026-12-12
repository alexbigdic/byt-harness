import { resolve } from "node:path";
import { PermissionGate, type PermissionMode } from "../permissions.js";
import { createDefaultRegistry } from "../tools/index.js";
import { Workspace } from "../workspace.js";
import { readVersion } from "../version.js";
import { runMcpServer } from "./server.js";

const MCP_HELP = `Usage: byt mcp-serve [options]

Expose byt-harness tools over MCP stdio (newline-delimited JSON-RPC).
Default permission is read-only; use --yolo only in a trusted workspace.

Options:
  -C, --workspace <dir>   Workspace root (default: cwd)
      --read-only         Allow read-only tools only (default)
      --plan              Read-only; writes and commands denied
      --yolo              Allow all tools without approval
      --allow <pattern>   Allow matching permission keys (repeatable)
      --no-sandbox        Disable the OS command sandbox (dangerous)
  -h, --help              Show this help
`;

export async function mcpServeMain(argv: string[]): Promise<number> {
  let workspace = process.cwd();
  let mode: PermissionMode = "read-only";
  const allow: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    const take = (): string | undefined => {
      i += 1;
      return argv[i];
    };
    switch (arg) {
      case "-h":
      case "--help":
        process.stderr.write(MCP_HELP);
        return 0;
      case "-C":
      case "--workspace": {
        const value = take();
        if (!value) return mcpError("--workspace requires a value");
        workspace = resolve(value);
        break;
      }
      case "--read-only":
        mode = "read-only";
        break;
      case "--plan":
        mode = "plan";
        break;
      case "--yolo":
        mode = "yolo";
        break;
      case "--no-sandbox":
        process.env.BYT_SANDBOX = "off";
        break;
      case "--allow": {
        const value = take();
        if (!value) return mcpError("--allow requires a value");
        allow.push(value);
        break;
      }
      default:
        return mcpError(`Unknown option: ${arg}`);
    }
  }
  const ws = new Workspace(workspace);
  await runMcpServer({
    registry: createDefaultRegistry(),
    workspace: ws,
    gate: new PermissionGate({ mode, allowPatterns: allow }),
    version: readVersion(),
  });
  return 0;
}

function mcpError(message: string): number {
  process.stderr.write(`byt mcp-serve: ${message}\nTry 'byt mcp-serve --help'.\n`);
  return 2;
}
