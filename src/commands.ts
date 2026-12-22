import { readFile, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, extname, join } from "node:path";

export interface CustomCommand {
  name: string;
  description: string;
  body: string;
  file: string;
  scope: "workspace" | "global";
}

export interface DiscoveredCommands {
  commands: CustomCommand[];
  warnings: string[];
}

export const MAX_COMMANDS = 100;
export const MAX_COMMAND_BYTES = 16 * 1024;
const NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,48}$/;

/**
 * Load reusable prompt commands from `.byt/commands/*.md` (workspace) and
 * `~/.byt-harness/commands/*.md` (global). Workspace commands win on name
 * collisions. The file body may use `$ARGUMENTS` or `$1`..`$9`.
 */
export async function discoverCommands(options: {
  workspace: string;
  home?: string;
  maxCommands?: number;
}): Promise<DiscoveredCommands> {
  const warnings: string[] = [];
  const byName = new Map<string, CustomCommand>();
  const maxCommands = options.maxCommands ?? MAX_COMMANDS;
  const roots: Array<{ dir: string; scope: "workspace" | "global" }> = [
    { dir: join(options.workspace, ".byt", "commands"), scope: "workspace" },
    { dir: join(options.home ?? homedir(), ".byt-harness", "commands"), scope: "global" },
  ];

  for (const root of roots) {
    let entries;
    try {
      entries = await readdir(root.dir, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      warnings.push(`${root.dir}: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (byName.size >= maxCommands) {
        warnings.push(`command limit ${maxCommands} reached; ignoring the rest`);
        break;
      }
      if (!entry.isFile() || extname(entry.name).toLowerCase() !== ".md") continue;
      const name = basename(entry.name, extname(entry.name));
      if (!NAME_PATTERN.test(name)) {
        warnings.push(`${entry.name}: command names must be lowercase letters, digits and hyphens`);
        continue;
      }
      if (byName.has(name)) {
        warnings.push(`${entry.name}: duplicate command "${name}" ignored (keeping ${byName.get(name)!.file})`);
        continue;
      }
      const file = join(root.dir, entry.name);
      try {
        const info = await stat(file);
        if (info.size > MAX_COMMAND_BYTES) {
          warnings.push(`${entry.name}: command file exceeds ${MAX_COMMAND_BYTES} bytes`);
          continue;
        }
        const { description, body } = parseCommandFile(await readFile(file, "utf8"));
        if (!body.trim()) {
          warnings.push(`${entry.name}: command body is empty`);
          continue;
        }
        byName.set(name, { name, description, body, file, scope: root.scope });
      } catch (error) {
        warnings.push(`${entry.name}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
  return { commands: [...byName.values()].sort((a, b) => a.name.localeCompare(b.name)), warnings };
}

/** Split an optional `--- description: ... ---` frontmatter block from the body. */
export function parseCommandFile(raw: string): { description: string; body: string } {
  const text = raw.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const match = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(text);
  if (!match) return { description: "", body: text.trim() };
  const description =
    /^description:\s*(.+)$/m.exec(match[1] ?? "")?.[1]?.trim().replace(/^["']|["']$/g, "") ?? "";
  return { description, body: text.slice(match[0].length).trim() };
}

/** Match `/name rest` against the known commands (exact name, space boundary). */
export function matchCommand(
  input: string,
  commands: CustomCommand[],
): { command: CustomCommand; args: string } | undefined {
  const trimmed = input.trim();
  if (!trimmed.startsWith("/")) return undefined;
  const space = trimmed.search(/\s/);
  const name = (space === -1 ? trimmed.slice(1) : trimmed.slice(1, space)).toLowerCase();
  const command = commands.find((item) => item.name === name);
  if (!command) return undefined;
  return { command, args: space === -1 ? "" : trimmed.slice(space + 1).trim() };
}

/** Substitute `$ARGUMENTS`/`$1`..`$9`, or append the args when no placeholder exists. */
export function expandCommand(command: CustomCommand, args: string): string {
  const positional = args === "" ? [] : args.split(/\s+/);
  const hasPlaceholder = /\$ARGUMENTS|\$[1-9]\b/.test(command.body);
  let output = command.body.replace(/\$ARGUMENTS/g, args).replace(/\$([1-9])\b/g, (_match, digit: string) => {
    return positional[Number(digit) - 1] ?? "";
  });
  if (!hasPlaceholder && args !== "") output = `${output}\n\n${args}`;
  return output.trim();
}
