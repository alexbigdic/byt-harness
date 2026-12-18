import { MemoryStore } from "./memory/store.js";

const HELP = `byt memory - manage long-term memory

Usage:
  byt memory list [--json] [--limit <n>]
  byt memory add <text> [--tag <tag>]...
  byt memory search <query> [--json] [--limit <n>]
  byt memory remove <id-prefix>

Options:
  -C, --workspace <dir>  Scope search to this workspace
      --limit <n>        Maximum results (default 20 for list, 5 for search)
      --json             Machine-readable output
  -h, --help             Show this help

Storage: ~/.byt-harness/memory/memories.jsonl (override with BYT_MEMORY_PATH)
`;

interface Parsed {
  command?: string;
  words: string[];
  tags: string[];
  limit?: number;
  json: boolean;
  workspace?: string;
}

export async function memoryMain(argv: string[]): Promise<number> {
  const parsed = parse(argv);
  if ("help" in parsed) {
    process.stdout.write(HELP);
    return 0;
  }
  if ("error" in parsed) {
    process.stderr.write(`byt memory: ${parsed.error}\n`);
    return 2;
  }
  const { command, words, tags, limit, json, workspace } = parsed;
  const store = MemoryStore.fromEnvironment();

  if (command === "list") {
    const records = (await store.list()).slice(0, limit ?? 20);
    if (json) {
      process.stdout.write(`${JSON.stringify({ memories: records }, null, 2)}\n`);
      return 0;
    }
    if (records.length === 0) {
      process.stdout.write("No memories saved.\n");
      return 0;
    }
    for (const record of records) {
      process.stdout.write(
        `${record.id}${record.tags.length ? ` [${record.tags.join(", ")}]` : ""}  ${firstLine(record.text, 120)}\n`,
      );
    }
    return 0;
  }

  if (command === "add") {
    const text = words.join(" ").trim();
    if (!text) {
      process.stderr.write("byt memory add: memory text is required\n");
      return 2;
    }
    const record = await store.add({ text, tags, workspace: workspace ?? null });
    process.stdout.write(`${json ? JSON.stringify(record) : `${record.merged ? "Updated" : "Saved"} ${record.id}.`}\n`);
    return 0;
  }

  if (command === "search") {
    const query = words.join(" ").trim();
    if (!query) {
      process.stderr.write("byt memory search: a query is required\n");
      return 2;
    }
    const hits = await store.search(query, { workspace: workspace ?? null, limit: limit ?? 5 });
    if (json) {
      process.stdout.write(`${JSON.stringify({ query, hits }, null, 2)}\n`);
      return 0;
    }
    if (hits.length === 0) {
      process.stdout.write(`No memories matched "${query}".\n`);
      return 0;
    }
    for (const hit of hits) {
      process.stdout.write(
        `[${hit.score.toFixed(2)}] ${hit.id}${hit.tags.length ? ` (${hit.tags.join(", ")})` : ""}\n${hit.text}\n\n`,
      );
    }
    return 0;
  }

  if (command === "remove") {
    const prefix = words[0];
    if (!prefix) {
      process.stderr.write("byt memory remove: an id prefix is required\n");
      return 2;
    }
    const matches = (await store.list()).filter((record) => record.id.startsWith(prefix));
    if (matches.length === 0) {
      process.stderr.write(`byt memory: no memory matches "${prefix}"\n`);
      return 1;
    }
    if (matches.length > 1) {
      process.stderr.write(
        `byt memory: "${prefix}" is ambiguous (${matches.map((record) => record.id).join(", ")})\n`,
      );
      return 1;
    }
    const removed = await store.remove(matches[0]!.id);
    process.stdout.write(`Forgot ${removed.id}.\n`);
    return 0;
  }

  process.stderr.write(`byt memory: unknown command "${command ?? ""}"\nTry 'byt memory --help'.\n`);
  return 2;
}

function parse(argv: string[]): Parsed | { help: true } | { error: string } {
  const parsed: Parsed = { words: [], tags: [], json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "-h" || arg === "--help") return { help: true };
    if (arg === "--json") {
      parsed.json = true;
      continue;
    }
    if (arg === "--tag" || arg === "--limit" || arg === "-C" || arg === "--workspace") {
      const value = argv[i + 1];
      if (value === undefined) return { error: `${arg} requires a value` };
      if (arg === "--tag") parsed.tags.push(value.toLowerCase());
      else if (arg === "--limit") {
        const limit = Number(value);
        if (!Number.isInteger(limit) || limit <= 0) return { error: `invalid --limit: ${value}` };
        parsed.limit = limit;
      } else parsed.workspace = value;
      i += 1;
      continue;
    }
    if (arg.startsWith("-")) return { error: `unknown option ${arg}` };
    if (parsed.command === undefined) parsed.command = arg;
    else parsed.words.push(arg);
  }
  return parsed;
}

function firstLine(text: string, max: number): string {
  const line = text.split("\n")[0] ?? "";
  return line.length <= max ? line : `${line.slice(0, max - 1)}…`;
}
