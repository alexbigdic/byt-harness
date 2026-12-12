import { resolve } from "node:path";
import { SessionStore } from "./session/store.js";
import { exportSessionMarkdown, SessionNotFoundError } from "./export.js";

const EXPORT_HELP = `byt export — export a session transcript to Markdown

Usage:
  byt export [options] <id>
  byt export [options] --latest

Options:
      --latest         Export the most recently updated session
      --output <file>  Destination .md file (default: <session-id>.md)
      --no-tools       Omit tool calls and results
      --system         Include the system prompt
      --force          Overwrite an existing output file
      --json           Emit a JSON result
  -h, --help           Show this help
`;

interface ExportArgs {
  id?: string;
  latest: boolean;
  output?: string;
  noTools: boolean;
  system: boolean;
  force: boolean;
  json: boolean;
}

function parseExportArgs(argv: string[]): ExportArgs | { help: true } | { error: string } {
  const args: ExportArgs = {
    latest: false,
    noTools: false,
    system: false,
    force: false,
    json: false,
  };
  const positionals: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "-h" || arg === "--help") return { help: true };
    if (arg === "--latest") { args.latest = true; continue; }
    if (arg === "--no-tools") { args.noTools = true; continue; }
    if (arg === "--system") { args.system = true; continue; }
    if (arg === "--force") { args.force = true; continue; }
    if (arg === "--json") { args.json = true; continue; }
    if (arg === "--output") {
      const next = argv[++i];
      if (!next) return { error: "--output requires a value" };
      args.output = next;
      continue;
    }
    if (!arg.startsWith("-")) { positionals.push(arg); continue; }
    return { error: `unknown option: ${arg}` };
  }
  args.id = positionals[0];
  return args;
}

export async function exportMain(argv: string[]): Promise<number> {
  const parsed = parseExportArgs(argv);
  if ("help" in parsed) {
    process.stdout.write(EXPORT_HELP);
    return 0;
  }
  if ("error" in parsed) {
    process.stderr.write(`byt export: ${parsed.error}\nTry 'byt export --help'.\n`);
    return 2;
  }
  if (parsed.latest === (parsed.id !== undefined)) {
    process.stderr.write("byt export: give exactly one of <id> or --latest.\n");
    return 2;
  }

  const store = new SessionStore();
  try {
    let id = parsed.id;
    if (parsed.latest) {
      const latest = await store.latest();
      if (!latest) {
        process.stderr.write("byt export: no sessions found.\n");
        return 1;
      }
      id = latest.id;
    }
    const destination = parsed.output ? resolve(parsed.output) : resolve(`${id!}.md`);
    const result = await exportSessionMarkdown(
      {
        store,
        id: id!,
        includeTools: !parsed.noTools,
        includeSystem: parsed.system,
        overwrite: parsed.force,
      },
      destination,
    );
    if (parsed.json) {
      process.stdout.write(`${JSON.stringify(result)}\n`);
    } else {
      process.stdout.write(`Exported ${result.messages} messages to ${result.path} (${result.bytes} bytes)\n`);
    }
    return 0;
  } catch (error) {
    if (error instanceof SessionNotFoundError) {
      process.stderr.write(`byt export: ${error.message}\n`);
      return 1;
    }
    process.stderr.write(`byt export: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}
