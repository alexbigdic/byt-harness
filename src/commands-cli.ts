import { resolve } from "node:path";
import { discoverCommands } from "./commands.js";

export async function commandsMain(argv: string[]): Promise<number> {
  let workspace = process.cwd();
  let json = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "-h" || arg === "--help") {
      process.stdout.write("Usage: byt commands [-C <dir>] [--json]\n\nList custom prompt commands.\n");
      return 0;
    }
    if (arg === "--json") { json = true; continue; }
    if (arg === "-C" || arg === "--workspace") {
      const value = argv[++i];
      if (!value) {
        process.stderr.write("byt commands: -C requires a directory\n");
        return 2;
      }
      workspace = resolve(value);
      continue;
    }
    process.stderr.write(`byt commands: unknown option ${arg}\n`);
    return 2;
  }
  const discovered = await discoverCommands({ workspace });
  for (const warning of discovered.warnings) process.stderr.write(`byt: command warning: ${warning}\n`);
  if (json) {
    process.stdout.write(`${JSON.stringify({ workspace, commands: discovered.commands }, null, 2)}\n`);
    return 0;
  }
  if (discovered.commands.length === 0) {
    process.stdout.write(
      "No custom commands. Add .byt/commands/<name>.md (body may use $ARGUMENTS or $1).\n",
    );
    return 0;
  }
  for (const command of discovered.commands) {
    process.stdout.write(
      `/${command.name}${command.description ? `  ${command.description}` : ""}  (${command.scope})\n`,
    );
  }
  return 0;
}
