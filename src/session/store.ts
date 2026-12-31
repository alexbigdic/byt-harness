import { randomBytes } from "node:crypto";
import { appendFile, mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { tokenize } from "../memory/tokens.js";
import type { ChatMessage } from "../providers/types.js";
import {
  clearRunStateFrom,
  InvalidRunStateError,
  loadRunStateFrom,
  runStateMatchesMessages,
  saveRunStateTo,
  type RunState,
} from "./run-state.js";

export interface SessionMeta {
  id: string;
  createdAt: string;
  updatedAt: string;
  workspace: string;
  model: string;
  title: string;
  /** Pinned sessions sort first in lists and searches. */
  pinned?: boolean;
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

export interface SessionSearchHit {
  meta: SessionMeta;
  score: number;
  /** Best matching line, clipped around the match. */
  snippet: string;
  /** 0-based index of the matching message in the transcript. */
  messageIndex: number;
}

const SEARCH_K1 = 1.2;
const SEARCH_B = 0.75;
const MAX_SEARCH_BYTES = 5 * 1024 * 1024;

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
    if (message.role === "user" && typeof message.content === "string" && message.content.trim() !== "") {
      const meta = await this.loadMeta(id).catch(() => null);
      if (meta && PLACEHOLDER_TITLES.has(meta.title.trim().toLowerCase())) {
        await this.writeMeta({ ...meta, title: deriveSessionTitle(message.content) });
      }
    }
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
    if (parsed.pinned !== undefined && typeof parsed.pinned !== "boolean") {
      throw new Error(`invalid session metadata: ${id}`);
    }
    return parsed as SessionMeta;
  }

  /** The interrupted run checkpoint for a session, or null when none exists. */
  async loadRunState(id: string): Promise<RunState | null> {
    await this.loadMeta(id);
    return loadRunStateFrom(this.dir(id));
  }

  /**
   * The interrupted run for a session, but only when its checkpoint still
   * matches the transcript. A corrupt or stale checkpoint is ignored.
   */
  async loadResumableRun(id: string): Promise<RunState | null> {
    let state: RunState | null;
    try {
      state = await this.loadRunState(id);
    } catch (error) {
      if (error instanceof InvalidRunStateError) return null;
      throw error;
    }
    if (!state) return null;
    const loaded = await this.load(id);
    const messages = loaded.messages.filter((message) => message.role !== "system");
    return runStateMatchesMessages(state, messages) ? state : null;
  }

  /** Atomically persist an in-flight run so it can be resumed after a crash or abort. */
  async saveRunState(id: string, state: RunState): Promise<void> {
    if (state.sessionId !== id) throw new Error("run state session id does not match");
    await saveRunStateTo(this.dir(id), state);
  }

  /** Remove an interrupted-run checkpoint (optionally only if it belongs to `runId`). */
  async clearRunState(id: string, runId?: string): Promise<void> {
    await clearRunStateFrom(this.dir(id), runId);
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

  /**
   * Rank stored sessions by relevance to a query (BM25 over user and
   * assistant text) and return the best matching line per session.
   */
  async searchSessions(
    query: string,
    options: { limit?: number; workspace?: string; maxSessions?: number } = {},
  ): Promise<SessionSearchHit[]> {
    const terms = [...new Set(tokenize(query))];
    if (terms.length === 0) return [];
    const metas = sortSessions(await this.list())
      .filter((meta) => options.workspace === undefined || meta.workspace === options.workspace)
      .slice(0, options.maxSessions ?? 300);

    const documents: Array<{
      meta: SessionMeta;
      counts: Map<string, number>;
      length: number;
      texts: Array<{ index: number; text: string }>;
    }> = [];
    for (const meta of metas) {
      const transcript = join(this.dir(meta.id), "transcript.jsonl");
      const fileInfo = await stat(transcript).catch(() => null);
      if (fileInfo === null || fileInfo.size > MAX_SEARCH_BYTES) continue;
      let loaded: LoadedSession;
      try {
        loaded = await this.load(meta.id);
      } catch {
        continue;
      }
      const texts: Array<{ index: number; text: string }> = [];
      loaded.messages.forEach((message, index) => {
        if (message.role !== "user" && message.role !== "assistant") return;
        if (typeof message.content === "string" && message.content.trim() !== "") {
          texts.push({ index, text: message.content });
        }
      });
      if (texts.length === 0) continue;
      const counts = new Map<string, number>();
      for (const { text } of texts) {
        for (const token of tokenize(text)) counts.set(token, (counts.get(token) ?? 0) + 1);
      }
      let length = 0;
      for (const count of counts.values()) length += count;
      documents.push({ meta, counts, length, texts });
    }
    if (documents.length === 0) return [];

    const averageLength =
      documents.reduce((sum, doc) => sum + doc.length, 0) / Math.max(1, documents.length);
    const hits: SessionSearchHit[] = [];
    for (const doc of documents) {
      let score = 0;
      for (const term of terms) {
        const tf = doc.counts.get(term) ?? 0;
        if (tf === 0) continue;
        const df = documents.filter((other) => other.counts.has(term)).length;
        const idf = Math.log(1 + (documents.length - df + 0.5) / (df + 0.5));
        const norm = 1 - SEARCH_B + (SEARCH_B * doc.length) / Math.max(1, averageLength);
        score += idf * ((tf * (SEARCH_K1 + 1)) / (tf + SEARCH_K1 * norm));
      }
      if (score === 0) continue;
      const best = bestSnippet(doc.texts, terms);
      hits.push({
        meta: doc.meta,
        score: Math.round(score * 1000) / 1000,
        snippet: best.snippet,
        messageIndex: best.index,
      });
    }
    hits.sort(
      (a, b) =>
        Number(Boolean(b.meta.pinned)) - Number(Boolean(a.meta.pinned)) ||
        b.score - a.score ||
        b.meta.updatedAt.localeCompare(a.meta.updatedAt),
    );
    return hits.slice(0, Math.max(1, Math.min(50, options.limit ?? 10)));
  }

  async touch(id: string): Promise<void> {
    const meta = await this.loadMeta(id);
    meta.updatedAt = new Date().toISOString();
    await this.writeMeta(meta);
  }

  /**
   * Copy a session into a new one (optionally truncated to the first N
   * messages), leaving the source untouched. Useful for exploring an
   * alternative path without losing the original conversation.
   */
  async fork(
    id: string,
    options: { title?: string; atMessage?: number } = {},
  ): Promise<SessionMeta> {
    const source = await this.load(id);
    if (
      options.atMessage !== undefined &&
      (!Number.isInteger(options.atMessage) || options.atMessage < 0)
    ) {
      throw new Error("atMessage must be a non-negative integer");
    }
    const messages =
      options.atMessage === undefined
        ? source.messages
        : source.messages.slice(0, options.atMessage);
    const meta = await this.create({
      workspace: source.meta.workspace,
      model: source.meta.model,
      title: options.title?.trim() || `${source.meta.title} (fork)`,
    });
    for (const message of messages) await this.append(meta.id, message);
    return (await this.loadMeta(meta.id)) as SessionMeta;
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

  /** Pin or unpin a session without changing its recency timestamp. */
  async setPinned(id: string, pinned: boolean): Promise<SessionMeta> {
    const meta = await this.loadMeta(id);
    const updated: SessionMeta = { ...meta };
    if (pinned) updated.pinned = true;
    else delete updated.pinned;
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

const PLACEHOLDER_TITLES = new Set([
  "untitled",
  "interactive chat",
  "tui chat",
  "web session",
  "new chat",
  "new session",
]);

/** Turn the first user message into a short, single-line session title. */
export function deriveSessionTitle(text: string, limit = 60): string {
  const first = text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line !== "");
  const clean = (first ?? "")
    .replace(/[`*_>#]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return "untitled";
  if (limit <= 1) return clean.slice(0, Math.max(1, limit));
  return clean.length > limit ? `${clean.slice(0, limit - 1).trimEnd()}…` : clean;
}

/** Pinned sessions first, then newest updatedAt first. */
export function sortSessions(metas: SessionMeta[]): SessionMeta[] {
  return [...metas].sort(
    (a, b) =>
      Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) ||
      b.updatedAt.localeCompare(a.updatedAt),
  );
}

function bestSnippet(
  texts: Array<{ index: number; text: string }>,
  terms: string[],
): { index: number; snippet: string } {
  let best = { index: texts[0]!.index, snippet: texts[0]!.text.slice(0, 160), score: 0 };
  for (const { index, text } of texts) {
    const lines = text.split("\n");
    for (const line of lines) {
      const lower = line.toLowerCase();
      let score = 0;
      for (const term of terms) if (lower.includes(term)) score += 1;
      if (score > best.score) {
        best = { index, snippet: clipAround(line, terms), score };
      }
    }
  }
  return { index: best.index, snippet: best.snippet };
}

function clipAround(line: string, terms: string[]): string {
  const clean = line.replace(/\s+/g, " ").trim();
  if (clean.length <= 160) return clean;
  const lower = clean.toLowerCase();
  let at = -1;
  for (const term of terms) {
    const index = lower.indexOf(term);
    if (index !== -1 && (at === -1 || index < at)) at = index;
  }
  const start = Math.max(0, (at === -1 ? 0 : at) - 50);
  const piece = clean.slice(start, start + 160);
  return `${start > 0 ? "…" : ""}${piece}${start + 160 < clean.length ? "…" : ""}`;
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
