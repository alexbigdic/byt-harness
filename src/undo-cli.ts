import { CheckpointStore } from "./checkpoints.js";

const HELP = `byt undo - revert the most recent file-changing tool call

Usage:
  byt undo [options]
  byt undo --list
  byt undo --id <checkpoint-id-or-prefix>

Options:
  -C, --workspace <dir>  Only undo checkpoints from this workspace
      --id <prefix>      Undo a specific checkpoint instead of the newest
      --list             List undoable checkpoints
      --json             Machine-readable output
      --yes              Do not prompt for confirmation
  -h, --help             Show this help

Checkpoints are written automatically before write_file/edit_file changes
and are stored in ~/.byt-harness/checkpoints (override with BYT_CHECKPOINTS_DIR).
`;

interface Args {
  list: boolean;
  id?: string;
  workspace?: string;
  json: boolean;
  yes: boolean;
}

function parse(argv: string[]): Args | { help: true } | { error: string } {
  const args: Args = { list: false, json: false, yes: false };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i]!;
    if (flag === "-h" || flag === "--help") return { help: true };
    if (flag === "--list") { args.list = true; continue; }
    if (flag === "--json") { args.json = true; continue; }
    if (flag === "--yes" || flag === "-y") { args.yes = true; continue; }
    if (flag === "--id") {
      const value = argv[++i];
      if (!value) return { error: "--id requires a value" };
      args.id = value;
      continue;
    }
    if (flag === "-C" || flag === "--workspace") {
      const value = argv[++i];
      if (!value) return { error: `${flag} requires a directory` };
      args.workspace = value;
      continue;
    }
    return { error: `unknown option: ${flag}` };
  }
  return args;
}

function describe(id: string): string {
  const dash = id.indexOf("-", 10);
  return dash === -1 ? id : id.slice(0, 8) + "…" + id.slice(-6);
}

export async function undoMain(argv: string[]): Promise<number> {
  const parsed = parse(argv);
  if ("help" in parsed) {
    process.stdout.write(HELP);
    return 0;
  }
  if ("error" in parsed) {
    process.stderr.write(`byt undo: ${parsed.error}\n`);
    return 2;
  }
  const store = new CheckpointStore();
  try {
    if (parsed.list) {
      const metas = await store.list();
      const filtered = parsed.workspace
        ? metas.filter((meta) => meta.workspace === parsed.workspace)
        : metas;
      if (parsed.json) {
        process.stdout.write(`${JSON.stringify(filtered, null, 2)}\n`);
      } else if (filtered.length === 0) {
        process.stdout.write("No checkpoints to undo.\n");
      } else {
        for (const meta of filtered) {
          process.stdout.write(
            `${meta.id}  ${meta.label}  · ${meta.entries.length} file(s) · ${meta.createdAt}\n`,
          );
        }
      }
      return 0;
    }

    const target = parsed.id ? await store.resolve(parsed.id) : (await store.list())[0];
    if (!target) {
      process.stdout.write("No checkpoints to undo.\n");
      return 1;
    }
    if (parsed.workspace && target.workspace !== parsed.workspace) {
      process.stderr.write(`byt undo: newest checkpoint belongs to ${target.workspace}\n`);
      return 1;
    }
    if (!parsed.yes && process.stdin.isTTY) {
      process.stderr.write(
        `Undo ${target.label} (${target.entries.length} file(s))? [y/N] `,
      );
      const answer = await new Promise<string>((resolve) => {
        let value = "";
        process.stdin.setEncoding("utf8");
        const onData = (chunk: string): void => {
          value += chunk;
          if (value.includes("\n")) {
            process.stdin.off("data", onData);
            resolve(value);
          }
        };
        process.stdin.on("data", onData);
      });
      if (!/^y(es)?$/i.test(answer.trim())) {
        process.stdout.write("Cancelled.\n");
        return 1;
      }
    }

    const result = await store.undo(target.id);
    if (parsed.json) {
      process.stdout.write(`${JSON.stringify(result)}\n`);
    } else {
      process.stdout.write(
        `Undid ${describe(result.id)} (${result.label}): ` +
          `${result.restored.length} restored, ${result.removed.length} removed` +
          (result.skipped.length ? `, ${result.skipped.length} skipped` : "") +
          "\n",
      );
      for (const entry of result.skipped) {
        process.stdout.write(`  skipped ${entry.path}: ${entry.reason}\n`);
      }
    }
    return 0;
  } catch (error) {
    process.stderr.write(`byt undo: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}
