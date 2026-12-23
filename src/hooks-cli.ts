import { resolve } from "node:path";
import { loadHooks, matcherMatches } from "./hooks.js";

const HELP = `byt hooks - inspect tool hooks

Usage:
  byt hooks [list] [-C <dir>] [--json] [--allow-workspace-hooks]

Hooks are shell commands run before/after tool calls, configured in
~/.byt-harness/hooks.json (and .byt/hooks.json with --allow-workspace-hooks):

  {
    "preToolUse":  [{ "matcher": "run_command", "command": "check-command.sh" }],
    "postToolUse": [{ "matcher": "write_*", "command": "format-changed.sh" }]
  }

The hook receives BYT_HOOK_EVENT, BYT_TOOL_NAME, BYT_TOOL_INPUT,
BYT_TOOL_RESULT (post only), BYT_TOOL_OK, BYT_WORKSPACE and BYT_SESSION_ID.
A preToolUse hook exits with code 2 to block the tool call.
`;

export async function hooksMain(argv: string[]): Promise<number> {
  let workspace = process.cwd();
  let json = false;
  let allowWorkspaceHooks: boolean | undefined;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "-h" || arg === "--help" || arg === "list") {
      if (arg !== "list") {
        process.stdout.write(HELP);
        return 0;
      }
      continue;
    }
    if (arg === "--json") { json = true; continue; }
    if (arg === "--allow-workspace-hooks") { allowWorkspaceHooks = true; continue; }
    if (arg === "-C" || arg === "--workspace") {
      const value = argv[++i];
      if (!value) {
        process.stderr.write("byt hooks: -C requires a directory\n");
        return 2;
      }
      workspace = resolve(value);
      continue;
    }
    process.stderr.write(`byt hooks: unknown option ${arg}\n`);
    return 2;
  }

  const loaded = await loadHooks({
    workspace,
    ...(allowWorkspaceHooks === undefined ? {} : { allowWorkspaceHooks }),
  });
  for (const warning of loaded.warnings) process.stderr.write(`byt: hook warning: ${warning}\n`);
  if (json) {
    process.stdout.write(`${JSON.stringify(loaded, null, 2)}\n`);
    return 0;
  }
  const events = Object.entries(loaded.hooks);
  if (events.length === 0) {
    process.stdout.write("No hooks configured.\n");
    return 0;
  }
  for (const [event, hooks] of events) {
    process.stdout.write(`${event}:\n`);
    for (const hook of hooks ?? []) {
      const matcher = hook.matcher ?? "*";
      process.stdout.write(
        `  ${hook.command}  (matcher ${matcher}${matcherMatches(hook.matcher, "read_file") ? " · matches read_file" : ""})\n`,
      );
    }
  }
  return 0;
}
