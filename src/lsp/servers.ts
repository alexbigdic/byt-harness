import { extname } from "node:path";

export interface LspServerCommand {
  command: string;
  args: string[];
}

/** Parse repeatable `--lsp <ext>=<command>` values such as `cpp=clangd --background-index=false`. */
export function parseLspServers(values: string[]): Record<string, LspServerCommand> {
  const servers: Record<string, LspServerCommand> = {};
  for (const value of values) {
    const separator = value.indexOf("=");
    if (separator <= 0) {
      throw new Error(`invalid --lsp value "${value}": expected <extension>=<command>`);
    }
    const extension = value
      .slice(0, separator)
      .trim()
      .toLowerCase()
      .replace(/^\./, "");
    const [command, ...args] = value.slice(separator + 1).trim().split(/\s+/).filter(Boolean);
    if (!extension || !command) {
      throw new Error(`invalid --lsp value "${value}": expected <extension>=<command>`);
    }
    servers[extension] = { command, args };
  }
  return servers;
}

export function resolveLspServer(
  servers: Record<string, LspServerCommand> | undefined,
  path: string,
): LspServerCommand | undefined {
  if (!servers) return undefined;
  const extension = extname(path).toLowerCase().replace(/^\./, "");
  return servers[extension];
}
