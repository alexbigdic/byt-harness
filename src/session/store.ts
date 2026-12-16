import { randomBytes } from "node:crypto";
import { appendFile, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ChatMessage } from "../providers/types.js";

export interface SessionMeta {
  id: string;
  createdAt: string;
  updatedAt: string;
  workspace: string;
  model: string;
  title: string;
}

export interface LoadedSession {
  meta: SessionMeta;
  messages: ChatMessage[];
  skippedLines: number;
}

export interface CreateSessionInput {
  workspace: string;
  model: string;
  title: string;
}

export class SessionNotFoundError extends Error {
  constructor(id: string) {
    super(`session not found: ${id}`);
    this.name = "SessionNotFoundError";
  }
}

export class AmbiguousSessionError extends Error {
  constructor(prefix: string, matches: string[]) {
    super(`ambiguous session prefix "${prefix}": ${matches.join(", ")}`);
    this.name = "AmbiguousSessionError";
  }
}

export function defaultSessionsDir(
  env: NodeJS.ProcessEnv = process.env,
  home = homedir(),
): string {
  const configured = env.BYT_SESSIONS_DIR?.trim();
  if (configured) return configured;
  return join(home, ".byt-harness", "sessions");
}

export class SessionStore {
  constructor(readonly root: string = defaultSessionsDir()) {}

  async create(input: CreateSessionInput): Promise<SessionMeta> {
    await mkdir(this.root, { recursive: true });
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const id = newSessionId();
      const dir = this.dir(id);
      try {
        await mkdir(dir);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
        throw error;
      }
      const now = new Date().toISOString();
      const meta: SessionMeta = {
        id,
        createdAt: now,
        updatedAt: now,
        workspace: input.workspace,
        model: input.model,
        title: truncate(input.title, 80),
      };
      await this.writeMeta(meta);
      await writeFile(join(dir, "transcript.jsonl"), "", "utf8");
      return meta;
    }
    throw new Error("could not allocate a session id");
  }

  async append(id: string, message: ChatMessage): Promise<void> {
    const line = JSON.stringify({ ts: new Date().toISOString(), message });
    await appendFile(join(this.dir(id), "transcript.jsonl"), `${line}\n`, "utf8");
  }

  async load(id: string): Promise<LoadedSession> {
    const meta = await this.loadMeta(id);
    const path = join(this.dir(id), "transcript.jsonl");
    let raw: string;
    try {
      raw = await readFile(path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return { meta, messages: [], skippedLines: 0 };
      }
      throw error;
    }
    const messages: ChatMessage[] = [];
    let skippedLines = 0;
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      try {
        const parsed = JSON.parse(line) as { message?: unknown };
        if (isChatMessage(parsed.message)) messages.push(parsed.message);
        else skippedLines += 1;
      } catch {
        skippedLines += 1;
      }
    }
    return { meta, messages, skippedLines };
  }

  async loadMeta(id: string): Promise<SessionMeta> {
    let raw: string;
    try {
      raw = await readFile(join(this.dir(id), "meta.json"), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        throw new SessionNotFoundError(id);
      }
      throw error;
    }
    const parsed = JSON.parse(raw) as Partial<SessionMeta>;
    if (
      parsed.id !== id ||
      typeof parsed.createdAt !== "string" ||
      typeof parsed.updatedAt !== "string" ||
      typeof parsed.workspace !== "string" ||
      typeof parsed.model !== "string" ||
      typeof parsed.title !== "string"
    ) {
      throw new Error(`invalid session metadata: ${id}`);
    }
    return parsed as SessionMeta;
  }

  /**
   * Resolve a full session id or a unique prefix (e.g. the 8-char ID shown in
   * the TUI/Web UI) to its full metadata. Throws when zero or multiple
   * sessions match.
   */
  async resolve(prefix: string, workspace?: string): Promise<SessionMeta> {
    const value = prefix.trim();
    if (!value) throw new SessionNotFoundError(prefix);
    // Resolve globally first: a full id (or globally unique short id) must work
    // across workspaces, matching the old loadMeta behaviour. `workspace` is
    // only a disambiguation hint when a fragment matches several sessions.
    const sessions = (await this.list()).sort((a, b) =>
      b.updatedAt.localeCompare(a.updatedAt),
    );

    // Try tiers in order of specificity; the first tier with a unique match wins.
    const tiers = [
      (meta: SessionMeta) => meta.id === value,
      (meta: SessionMeta) => meta.id.endsWith(value),
      (meta: SessionMeta) => meta.id.startsWith(value),
      (meta: SessionMeta) => meta.id.includes(value),
    ];
    for (const matches of tiers) {
      const found = sessions.filter(matches);
      if (found.length === 0) continue;
      if (found.length === 1) return found[0]!;
      // Multiple matches: prefer the ones in the requested workspace.
      if (workspace !== undefined) {
        const scoped = found.filter((meta) => meta.workspace === workspace);
        if (scoped.length === 1) return scoped[0]!;
      }
      throw new AmbiguousSessionError(value, found.map((meta) => meta.id));
    }
    throw new SessionNotFoundError(prefix);
  }

  async latest(workspace?: string): Promise<SessionMeta | undefined> {
    const sessions = await this.list();
    const filtered = workspace
      ? sessions.filter((session) => session.workspace === workspace)
      : sessions;
    return filtered.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  }

  async list(): Promise<SessionMeta[]> {
    let entries;
    try {
      entries = await readdir(this.root, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    const metas: SessionMeta[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !isValidId(entry.name)) continue;
      try {
        metas.push(await this.loadMeta(entry.name));
      } catch {
        // Ignore incomplete or corrupt session directories.
      }
    }
    return metas;
  }

  async touch(id: string): Promise<void> {
    const meta = await this.loadMeta(id);
    meta.updatedAt = new Date().toISOString();
    await this.writeMeta(meta);
  }

  async rename(id: string, title: string): Promise<SessionMeta> {
    const nextTitle = title.trim();
    if (!nextTitle) throw new Error("session title must not be empty");
    const meta = await this.loadMeta(id);
    const updated: SessionMeta = {
      ...meta,
      title: truncate(nextTitle, 80),
      updatedAt: new Date().toISOString(),
    };
    await this.writeMeta(updated);
    return updated;
  }

  async remove(id: string): Promise<void> {
    await this.loadMeta(id);
    await rm(this.dir(id), { recursive: true, force: true });
  }

  dir(id: string): string {
    if (!isValidId(id)) throw new Error(`invalid session id: ${id}`);
    return join(this.root, id);
  }

  private async writeMeta(meta: SessionMeta): Promise<void> {
    const path = join(this.dir(meta.id), "meta.json");
    const temp = `${path}.tmp-${process.pid}-${randomBytes(3).toString("hex")}`;
    await writeFile(temp, `${JSON.stringify(meta, null, 2)}\n`, "utf8");
    await rename(temp, path);
  }
}

/** Short, human-friendly session ID: everything after the date prefix. */
export function shortId(id: string): string {
  const dash = id.indexOf("-");
  return dash === -1 ? id : id.slice(dash + 1);
}

function newSessionId(): string {
  const timestamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..+$/, "").replace("T", "-");
  return `${timestamp}-${randomBytes(3).toString("hex")}`;
}

function isValidId(id: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(id) && !id.includes("..");
}

function isChatMessage(value: unknown): value is ChatMessage {
  if (!value || typeof value !== "object") return false;
  const message = value as Record<string, unknown>;
  if (!["system", "user", "assistant", "tool"].includes(String(message.role))) return false;
  if (message.content !== null && message.content !== undefined && typeof message.content !== "string") return false;
  if (message.tool_calls !== undefined && !Array.isArray(message.tool_calls)) return false;
  return true;
}

function truncate(text: string, limit: number): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  return collapsed.length <= limit ? collapsed : `${collapsed.slice(0, limit)}…`;
}
