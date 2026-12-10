import { readFileSync } from "node:fs";
import type { McpServerConfig } from "./client.js";

interface RawServer {
  command?: unknown;
  args?: unknown;
  env?: unknown;
  cwd?: unknown;
}

/** Parse `--mcp name=command --arg ...` (quotes are honored). */
export function parseMcpSpec(spec: string): McpServerConfig {
  const equals = spec.indexOf("=");
  if (equals <= 0) {
    throw new Error(`--mcp must be name=command, got "${spec}"`);
  }
  const name = spec.slice(0, equals).trim();
  const commandLine = spec.slice(equals + 1).trim();
  if (!/^[a-zA-Z0-9_-]+$/.test(name)) {
    throw new Error(`invalid MCP server name: "${name}"`);
  }
  const tokens = splitCommand(commandLine);
  if (tokens.length === 0) throw new Error(`--mcp ${name} has no command`);
  return { name, command: tokens[0]!, args: tokens.slice(1) };
}

export function loadMcpConfig(path: string): McpServerConfig[] {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`cannot read MCP config ${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!isRecord(raw) || !isRecord(raw.mcpServers)) {
    throw new Error(`MCP config ${path} must contain an "mcpServers" object`);
  }
  return Object.entries(raw.mcpServers).map(([name, value]) => normalizeServer(name, value));
}

export function resolveMcpServers(specs: string[], configPath?: string): McpServerConfig[] {
  const servers = configPath ? loadMcpConfig(configPath) : [];
  servers.push(...specs.map(parseMcpSpec));
  const names = new Set<string>();
  for (const server of servers) {
    if (names.has(server.name)) throw new Error(`duplicate MCP server name: ${server.name}`);
    names.add(server.name);
  }
  return servers;
}

function normalizeServer(name: string, value: unknown): McpServerConfig {
  if (!/^[a-zA-Z0-9_-]+$/.test(name)) throw new Error(`invalid MCP server name: "${name}"`);
  if (!isRecord(value) || typeof value.command !== "string" || value.command.trim() === "") {
    throw new Error(`MCP server "${name}" needs a non-empty command`);
  }
  const server: McpServerConfig = { name, command: value.command };
  if (value.args !== undefined) {
    if (!Array.isArray(value.args) || value.args.some((arg) => typeof arg !== "string")) {
      throw new Error(`MCP server "${name}" args must be strings`);
    }
    server.args = value.args;
  }
  if (value.env !== undefined) {
    if (!isRecord(value.env) || Object.values(value.env).some((item) => typeof item !== "string")) {
      throw new Error(`MCP server "${name}" env must be string values`);
    }
    server.env = value.env as Record<string, string>;
  }
  if (value.cwd !== undefined) {
    if (typeof value.cwd !== "string") throw new Error(`MCP server "${name}" cwd must be a string`);
    server.cwd = value.cwd;
  }
  return server;
}

function splitCommand(input: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: "'" | '"' | undefined;
  let escaping = false;
  for (const char of input) {
    if (escaping) {
      current += char;
      escaping = false;
      continue;
    }
    if (char === "\\" && quote !== "'") {
      escaping = true;
      continue;
    }
    if (quote) {
      if (char === quote) quote = undefined;
      else current += char;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
    } else if (/\s/.test(char)) {
      if (current) {
        tokens.push(current);
        current = "";
      }
    } else {
      current += char;
    }
  }
  if (escaping) current += "\\";
  if (quote) throw new Error("unterminated quote in --mcp command");
  if (current) tokens.push(current);
  return tokens;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
