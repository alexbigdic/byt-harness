import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { SessionStore, shortId, sortSessions } from "./session/store.js";

const SESSIONS_HELP = `byt sessions — list and manage sessions

Usage:
  byt sessions [options]
  byt sessions search <query...>
  byt sessions fork <id-or-prefix> [--title <title>] [--at <message-count>]
  byt sessions rename <id-or-prefix> <title>
  byt sessions pin <id-or-prefix>
  byt sessions unpin <id-or-prefix>
  byt sessions delete <id-or-prefix>

Options:
  -C, --workspace <dir>  Only show sessions for this workspace
      --limit <n>        Maximum sessions to show (default 20)
      --json             Emit a JSON array
  -h, --help             Show this help
`;

interface SessionsArgs {
  workspace?: string;
  limit: number;
  json: boolean;
}

function parse(argv: string[]): SessionsArgs | { help: true } | { error: string } {
  const args: SessionsArgs = { limit: 20, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i]!;
    if (flag === "-h" || flag === "--help") return { help: true };
    if (flag === "--json") { args.json = true; continue; }
    if (flag === "--limit") {
      const value = argv[++i];
      if (!value || !/^\d+$/.test(value) || Number(value) < 1) {
        return { error: "--limit must be a positive integer" };
      }
      args.limit = Number(value);
      continue;
    }
    if (flag === "-C" || flag === "--workspace") {
      const value = argv[++i];
      if (!value) return { error: `${flag} requires a directory` };
      args.workspace = resolve(value);
      continue;
    }
    return { error: `unknown option: ${flag}` };
  }
  return args;
}

function age(iso: string): string {
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 0) return "";
  if (ms < 60_000) return "just now";
  if (ms < 3_600_000) return `${Math.floor(ms / 60_000)}m ago`;
  if (ms < 86_400_000) return `${Math.floor(ms / 3_600_000)}h ago`;
  return `${Math.floor(ms / 86_400_000)}d ago`;
}

function title(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > 48 ? `${clean.slice(0, 47)}…` : clean;
}

export async function sessionsMain(argv: string[]): Promise<number> {
  const [subcommand, ...rest] = argv;
  if (subcommand === "search") {
    return searchMain(rest);
  }
  if (subcommand === "fork") {
    return forkMain(rest);
  }
  if (subcommand === "pin" || subcommand === "unpin") {
    const store = new SessionStore();
    const selector = rest[0];
    if (!selector) {
      process.stderr.write(`byt sessions ${subcommand}: missing session id\n`);
      return 2;
    }
    try {
      const meta = await store.resolve(selector);
      const updated = await store.setPinned(meta.id, subcommand === "pin");
      process.stdout.write(
        `${updated.pinned ? "Pinned" : "Unpinned"} ${shortId(updated.id)}.\n`,
      );
      return 0;
    } catch (error) {
      process.stderr.write(
        `byt sessions ${subcommand}: ${error instanceof Error ? error.message : String(error)}\n`,
      );
      return 1;
    }
  }
  if (subcommand === "rename" || subcommand === "delete" || subcommand === "rm") {
    const store = new SessionStore();
    const selector = rest[0];
    if (!selector) {
      process.stderr.write(`byt sessions ${subcommand}: missing session id\n`);
      return 2;
    }
    try {
      const meta = await store.resolve(selector);
      if (subcommand === "rename") {
        const nextTitle = rest.slice(1).join(" ").trim();
        if (!nextTitle) {
          process.stderr.write("byt sessions rename: missing title\n");
          return 2;
        }
        const updated = await store.rename(meta.id, nextTitle);
        process.stdout.write(`Renamed ${shortId(updated.id)} to "${updated.title}".\n`);
      } else {
        await store.remove(meta.id);
        process.stdout.write(`Deleted ${shortId(meta.id)}.\n`);
      }
      return 0;
    } catch (error) {
      process.stderr.write(
        `byt sessions ${subcommand}: ${error instanceof Error ? error.message : String(error)}\n`,
      );
      return 1;
    }
  }
  const parsed = parse(argv);
  if ("help" in parsed) {
    process.stdout.write(SESSIONS_HELP);
    return 0;
  }
  if ("error" in parsed) {
    process.stderr.write(`byt sessions: ${parsed.error}\nTry 'byt sessions --help'.\n`);
    return 2;
  }
  const store = new SessionStore();
  let sessions = await store.list();
  if (parsed.workspace) {
    // Compare real paths: a session may store the realpath while the user
    // passes a symlinked path (e.g. /tmp vs /private/tmp on macOS).
    const requested = parsed.workspace;
    const target = await realpath(requested).catch(() => resolve(requested));
    const targetById = new Map<string, string>();
    for (const session of sessions) {
      const real = await realpath(session.workspace).catch(() => resolve(session.workspace));
      targetById.set(session.id, real);
    }
    sessions = sessions.filter((s) => targetById.get(s.id) === target);
  }
  sessions = sortSessions(sessions);
  if (parsed.json) {
    process.stdout.write(`${JSON.stringify(sessions.slice(0, parsed.limit), null, 2)}\n`);
    return 0;
  }
  if (sessions.length === 0) {
    process.stdout.write("No sessions found.\n");
    return 0;
  }
  process.stdout.write(`Sessions (${sessions.length}):\n`);
  for (const s of sessions.slice(0, parsed.limit)) {
    process.stdout.write(`${s.pinned ? "★ " : ""}${shortId(s.id)}  ${title(s.title)}  · ${s.model} · ${age(s.updatedAt)}\n`);
  }
  return 0;
}

async function searchMain(argv: string[]): Promise<number> {
  const words: string[] = [];
  let workspace: string | undefined;
  let limit = 10;
  let json = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "-h" || arg === "--help") {
      process.stdout.write(
        "Usage: byt sessions search <query...> [-C <dir>] [--limit <n>] [--json]\n",
      );
      return 0;
    }
    if (arg === "--json") { json = true; continue; }
    if (arg === "--limit") {
      const value = argv[++i];
      if (!value || !/^\d+$/.test(value) || Number(value) < 1) {
        process.stderr.write("byt sessions search: --limit must be a positive integer\n");
        return 2;
      }
      limit = Number(value);
      continue;
    }
    if (arg === "-C" || arg === "--workspace") {
      const value = argv[++i];
      if (!value) {
        process.stderr.write("byt sessions search: -C requires a directory\n");
        return 2;
      }
      workspace = resolve(value);
      continue;
    }
    if (arg.startsWith("-")) {
      process.stderr.write(`byt sessions search: unknown option: ${arg}\n`);
      return 2;
    }
    words.push(arg);
  }
  const query = words.join(" ").trim();
  if (!query) {
    process.stderr.write("byt sessions search: a query is required\n");
    return 2;
  }
  let scope: string | undefined;
  if (workspace !== undefined) {
    scope = await realpath(workspace).catch(() => resolve(workspace));
  }
  const store = new SessionStore();
  const hits = await store.searchSessions(query, { limit, ...(scope ? { workspace: scope } : {}) });
  if (json) {
    process.stdout.write(`${JSON.stringify(hits, null, 2)}\n`);
    return hits.length > 0 ? 0 : 1;
  }
  if (hits.length === 0) {
    process.stdout.write(`No sessions matched "${query}".\n`);
    return 1;
  }
  process.stdout.write(`Sessions matching "${query}" (${hits.length}):\n`);
  for (const hit of hits) {
    process.stdout.write(
      `\n${shortId(hit.meta.id)}  ${title(hit.meta.title)}  · ${hit.meta.model} · ${age(hit.meta.updatedAt)} · score ${hit.score}\n` +
        `  ${hit.snippet}\n`,
    );
  }
  return 0;
}

async function forkMain(argv: string[]): Promise<number> {
  const positionals: string[] = [];
  let title: string | undefined;
  let at: number | undefined;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "-h" || arg === "--help") {
      process.stdout.write(
        "Usage: byt sessions fork <id-or-prefix> [--title <title>] [--at <message-count>]\n",
      );
      return 0;
    }
    if (arg === "--title") {
      title = argv[++i];
      if (!title) {
        process.stderr.write("byt sessions fork: --title requires a value\n");
        return 2;
      }
      continue;
    }
    if (arg === "--at") {
      const value = argv[++i];
      if (!value || !/^\d+$/.test(value)) {
        process.stderr.write("byt sessions fork: --at requires a non-negative integer\n");
        return 2;
      }
      at = Number(value);
      continue;
    }
    if (arg.startsWith("-")) {
      process.stderr.write(`byt sessions fork: unknown option: ${arg}\n`);
      return 2;
    }
    positionals.push(arg);
  }
  if (positionals.length !== 1) {
    process.stderr.write("byt sessions fork: provide exactly one session id\n");
    return 2;
  }
  const store = new SessionStore();
  try {
    const source = await store.resolve(positionals[0]!);
    const forked = await store.fork(source.id, { title, atMessage: at });
    process.stdout.write(
      `Forked ${shortId(source.id)} -> ${shortId(forked.id)} (${forked.title})\n`,
    );
    return 0;
  } catch (error) {
    process.stderr.write(
      `byt sessions fork: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    return 1;
  }
}
