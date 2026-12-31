import { timingSafeEqual } from "node:crypto";
import { createServer as createHttpServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Harness } from "../harness.js";
import type { ImageInput } from "../providers/types.js";
import type { AgentEvent } from "../agent/loop.js";
import { costOf, type PricingTable } from "../pricing.js";
import { ApprovalBroker, writeSseEvent } from "./approvals.js";
import { renderSessionMarkdown } from "../export.js";
import { discoverCommands, expandCommand, matchCommand } from "../commands.js";
import { expandMentions } from "../mentions.js";
import { approveDraft, listDrafts, readDraft, rejectDraft } from "../skills-drafts.js";
import { discoverSkills } from "../skills.js";
import { SessionNotFoundError, sortSessions, type SessionStore } from "../session/store.js";
import type { RunState } from "../session/run-state.js";
import { listWorkspaceFiles, rankFiles } from "../tui/files.js";
import { WEB_UI } from "./web.js";

export const MAX_RUN_IMAGES = 4;
export const MAX_RUN_IMAGE_BYTES = 2 * 1024 * 1024;
const RUN_BODY_LIMIT = 16 * 1024 * 1024;
const IMAGE_DATA_URL = /^data:image\/(png|jpeg|webp|gif);base64,([A-Za-z0-9+/]+={0,2})$/;

export interface BytServerOptions {
  harness: Harness;
  sessionStore?: SessionStore | null;
  maxBodyBytes?: number;
  /** Create a session automatically when /api/run has no sessionId. */
  defaultSession?: boolean;
  /** Require this bearer token for every /api/* request. */
  token?: string;
  /** Per-model prices used to annotate usage events with a cost. */
  pricing?: PricingTable;
  /** Enables the approval round-trip for gated tool calls. */
  broker?: ApprovalBroker;
}

export function createBytServer(options: BytServerOptions): Server {
  const activeSessions = new Set<string>();
  let filesCache: { root: string; at: number; files: string[] } | null = null;
  const listFiles = async (): Promise<string[]> => {
    const root = options.harness.workspace.root;
    const now = Date.now();
    if (filesCache && filesCache.root === root && now - filesCache.at < 1500) return filesCache.files;
    const files = await listWorkspaceFiles(root, { limit: 5000 });
    filesCache = { root, at: Date.now(), files };
    return files;
  };
  if (options.broker) {
    options.harness.gate.setApprover((request) => options.broker!.request(request));
  }
  return createHttpServer((request, response) => {
    void handleRequest(request, response, options, activeSessions, listFiles).catch((error) => {
      if (!response.headersSent) sendJson(response, 500, { error: messageOf(error) });
      else response.end();
    });
  });
}

async function handleRequest(
  request: IncomingMessage,
  response: ServerResponse,
  options: BytServerOptions,
  activeSessions: Set<string>,
  listFiles: () => Promise<string[]>,
): Promise<void> {
  const url = new URL(request.url ?? "/", "http://localhost");
  const method = request.method ?? "GET";
  setSecurityHeaders(response);

  if (url.pathname.startsWith("/api/") && options.token && !isAuthorized(request, options.token)) {
    response.setHeader("www-authenticate", "Bearer");
    sendJson(response, 401, { error: "unauthorized" });
    return;
  }

  if (method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    response.end(WEB_UI);
    return;
  }
  if (method === "GET" && url.pathname === "/favicon.ico") {
    response.writeHead(204);
    response.end();
    return;
  }
  if (method === "GET" && url.pathname === "/api/health") {
    const models = Array.from(
      new Set([options.harness.model, ...Object.keys(options.pricing ?? {})]),
    );
    sendJson(response, 200, {
      ok: true,
      model: options.harness.model,
      workspace: options.harness.workspace.root,
      mode: options.harness.permissionMode,
      sessions: options.sessionStore !== null && options.sessionStore !== undefined,
      contextWindow: options.harness.contextWindow,
      maxTurns: options.harness.maxTurns,
      toolCount: options.harness.registry.list().length,
      models,
      pricing: options.pricing ?? {},
    });
    return;
  }
  if (method === "GET" && url.pathname === "/api/mentions") {
    const query = (url.searchParams.get("q") ?? "").trim();
    if (query.length > 200) {
      sendJson(response, 400, { error: "query is too long" });
      return;
    }
    const rawLimit = url.searchParams.get("limit");
    let limit = 10;
    if (rawLimit !== null) {
      if (!/^\d+$/.test(rawLimit) || Number(rawLimit) < 1 || Number(rawLimit) > 50) {
        sendJson(response, 400, { error: "limit must be an integer from 1 to 50" });
        return;
      }
      limit = Number(rawLimit);
    }
    const files = await listFiles();
    sendJson(response, 200, { query, files: rankFiles(files, query, limit) });
    return;
  }
  if (method === "GET" && url.pathname === "/api/commands") {
    const discovered = await discoverCommands({ workspace: options.harness.workspace.root });
    sendJson(response, 200, {
      commands: discovered.commands.map(({ name, description, scope }) => ({
        name,
        description,
        scope,
      })),
      warnings: discovered.warnings,
    });
    return;
  }
  if (method === "GET" && url.pathname === "/api/sessions") {
    if (!options.sessionStore) {
      sendJson(response, 200, { sessions: [] });
      return;
    }
    const sessions = await options.sessionStore.list();
    sendJson(response, 200, {
      sessions: sortSessions(
        sessions.filter((session) => session.workspace === options.harness.workspace.root),
      ),
    });
    return;
  }
  if (method === "POST" && url.pathname === "/api/sessions") {
    if (!options.sessionStore) {
      sendJson(response, 400, { error: "sessions are disabled" });
      return;
    }
    const body = await readJson(request, options.maxBodyBytes);
    const title = typeof body.title === "string" && body.title.trim() ? body.title : "web session";
    const meta = await options.sessionStore.create({
      workspace: options.harness.workspace.root,
      model: options.harness.model,
      title,
    });
    sendJson(response, 201, meta);
    return;
  }
  if (method === "GET" && url.pathname === "/api/sessions/search") {
    if (!options.sessionStore) {
      sendJson(response, 400, { error: "sessions are disabled" });
      return;
    }
    const query = (url.searchParams.get("q") ?? "").trim();
    if (!query) {
      sendJson(response, 400, { error: "query is required" });
      return;
    }
    if (query.length > 500) {
      sendJson(response, 400, { error: "query is too long" });
      return;
    }
    const rawLimit = url.searchParams.get("limit");
    let limit = 20;
    if (rawLimit !== null) {
      if (!/^\d+$/.test(rawLimit) || Number(rawLimit) < 1 || Number(rawLimit) > 50) {
        sendJson(response, 400, { error: "limit must be an integer from 1 to 50" });
        return;
      }
      limit = Number(rawLimit);
    }
    const hits = await options.sessionStore.searchSessions(query, {
      limit,
      workspace: options.harness.workspace.root,
    });
    sendJson(response, 200, { query, hits });
    return;
  }
  if (method === "GET" && url.pathname.endsWith("/export") && url.pathname.startsWith("/api/sessions/")) {
    if (!options.sessionStore) {
      sendJson(response, 400, { error: "sessions are disabled" });
      return;
    }
    const rawId = url.pathname.slice("/api/sessions/".length, -"/export".length);
    const id = decodeURIComponent(rawId);
    if (!id) {
      sendJson(response, 400, { error: "missing session id" });
      return;
    }
    try {
      const loaded = await options.sessionStore.load(id);
      const markdown = renderSessionMarkdown(loaded.meta, loaded.messages);
      const filename = `${id}.md`;
      response.writeHead(200, {
        "content-type": "text/markdown; charset=utf-8",
        "content-disposition": `attachment; filename="${filename}"`,
        "cache-control": "no-store",
      });
      response.end(markdown);
    } catch (error) {
      if (error instanceof SessionNotFoundError) sendJson(response, 404, { error: error.message });
      else throw error;
    }
    return;
  }
  if (method === "GET" && url.pathname === "/api/skills") {
    const workspace = options.harness.workspace.root;
    const discovered = await discoverSkills({ workspace });
    const drafts = await listDrafts(workspace);
    sendJson(response, 200, {
      skills: discovered.skills.map(({ name, description, source, dir }) => ({
        name,
        description,
        source,
        dir,
      })),
      drafts: drafts.drafts,
      warnings: [...discovered.warnings, ...drafts.warnings],
    });
    return;
  }
  if (method === "GET" && /^\/api\/skills\/[^/]+$/.test(url.pathname)) {
    const name = decodeURIComponent(url.pathname.slice("/api/skills/".length));
    try {
      const { draft, raw } = await readDraft(options.harness.workspace.root, name);
      sendJson(response, 200, { draft, content: raw });
    } catch (error) {
      sendJson(response, 404, { error: messageOf(error) });
    }
    return;
  }
  if (method === "POST" && /^\/api\/skills\/[^/]+\/(approve|reject)$/.test(url.pathname)) {
    const [, , , rawName, action] = url.pathname.split("/");
    const name = decodeURIComponent(rawName ?? "");
    try {
      if (action === "approve") {
        sendJson(response, 200, await approveDraft(options.harness.workspace.root, name));
      } else {
        await rejectDraft(options.harness.workspace.root, name);
        sendJson(response, 200, { ok: true, rejected: name });
      }
    } catch (error) {
      sendJson(response, 404, { error: messageOf(error) });
    }
    return;
  }
  if (method === "POST" && /^\/api\/sessions\/[^/]+\/fork$/.test(url.pathname)) {
    if (!options.sessionStore) {
      sendJson(response, 400, { error: "sessions are disabled" });
      return;
    }
    const id = decodeURIComponent(
      url.pathname.slice("/api/sessions/".length, -"/fork".length),
    );
    let body: Record<string, unknown>;
    try {
      body = await readJson(request, options.maxBodyBytes);
    } catch (error) {
      sendJson(response, 400, { error: messageOf(error) });
      return;
    }
    if (
      body.atMessage !== undefined &&
      (typeof body.atMessage !== "number" ||
        !Number.isInteger(body.atMessage) ||
        body.atMessage < 0)
    ) {
      sendJson(response, 400, { error: "atMessage must be a non-negative integer" });
      return;
    }
    if (body.title !== undefined && typeof body.title !== "string") {
      sendJson(response, 400, { error: "title must be a string" });
      return;
    }
    try {
      const meta = await options.sessionStore.fork(id, {
        ...(body.atMessage !== undefined ? { atMessage: body.atMessage } : {}),
        ...(typeof body.title === "string" && body.title.trim() ? { title: body.title } : {}),
      });
      sendJson(response, 201, meta);
    } catch (error) {
      if (error instanceof SessionNotFoundError) sendJson(response, 404, { error: error.message });
      else throw error;
    }
    return;
  }
  if (method === "POST" && /^\/api\/sessions\/[^/]+\/resume$/.test(url.pathname)) {
    if (!options.sessionStore) {
      sendJson(response, 400, { error: "sessions are disabled" });
      return;
    }
    const id = decodeURIComponent(
      url.pathname.slice("/api/sessions/".length, -"/resume".length),
    );
    if (!id || id.includes("/")) {
      sendJson(response, 400, { error: "missing session id" });
      return;
    }
    let body: Record<string, unknown>;
    try {
      body = await readJson(request, options.maxBodyBytes);
    } catch (error) {
      sendJson(response, 400, { error: messageOf(error) });
      return;
    }
    if (
      body.model !== undefined &&
      (typeof body.model !== "string" || body.model.trim().length > 200)
    ) {
      sendJson(response, 400, { error: "model must be a string of at most 200 characters" });
      return;
    }
    const requestedModel = typeof body.model === "string" ? body.model.trim() : "";
    if (activeSessions.has(id)) {
      sendJson(response, 409, { error: "session is already running" });
      return;
    }
    try {
      const run = await options.sessionStore.loadResumableRun(id);
      if (!run) {
        sendJson(response, 409, { error: "no interrupted run to resume for this session" });
        return;
      }
      await streamRun(options, activeSessions, response, {
        sessionId: id,
        effectiveModel: requestedModel || run.model,
        meta: { resumed: true },
        run: (signal) =>
          options.harness.resume(id, {
            signal,
            ...(requestedModel ? { model: requestedModel } : {}),
          }),
      });
    } catch (error) {
      if (error instanceof SessionNotFoundError) sendJson(response, 404, { error: error.message });
      else throw error;
    }
    return;
  }
  if (
    (method === "PATCH" || method === "DELETE") &&
    url.pathname.startsWith("/api/sessions/")
  ) {
    if (!options.sessionStore) {
      sendJson(response, 400, { error: "sessions are disabled" });
      return;
    }
    const id = decodeURIComponent(url.pathname.slice("/api/sessions/".length));
    if (!id || id.includes("/")) {
      sendJson(response, 400, { error: "missing session id" });
      return;
    }
    if (activeSessions.has(id)) {
      sendJson(response, 409, { error: "session is running" });
      return;
    }
    try {
      if (method === "DELETE") {
        await options.sessionStore.remove(id);
        response.writeHead(204, { "cache-control": "no-store" });
        response.end();
        return;
      }
      const body = await readJson(request, options.maxBodyBytes);
      const hasTitle = Object.prototype.hasOwnProperty.call(body, "title");
      const hasPinned = Object.prototype.hasOwnProperty.call(body, "pinned");
      if (!hasTitle && !hasPinned) {
        sendJson(response, 400, { error: "title or pinned is required" });
        return;
      }
      if (hasTitle && (typeof body.title !== "string" || !body.title.trim())) {
        sendJson(response, 400, { error: "title is required" });
        return;
      }
      if (hasPinned && typeof body.pinned !== "boolean") {
        sendJson(response, 400, { error: "pinned must be a boolean" });
        return;
      }
      let meta = await options.sessionStore.loadMeta(id);
      if (hasTitle) meta = await options.sessionStore.rename(id, body.title as string);
      if (hasPinned) meta = await options.sessionStore.setPinned(id, body.pinned as boolean);
      sendJson(response, 200, meta);
    } catch (error) {
      if (error instanceof SessionNotFoundError) sendJson(response, 404, { error: error.message });
      else throw error;
    }
    return;
  }
  if (method === "GET" && url.pathname.startsWith("/api/sessions/")) {
    if (!options.sessionStore) {
      sendJson(response, 400, { error: "sessions are disabled" });
      return;
    }
    const id = decodeURIComponent(url.pathname.slice("/api/sessions/".length));
    if (!id) {
      sendJson(response, 400, { error: "missing session id" });
      return;
    }
    try {
      const loaded = await options.sessionStore.load(id);
      const run = await options.sessionStore.loadResumableRun(id);
      sendJson(response, 200, { ...loaded, run: run ? summarizeRun(run) : null });
    } catch (error) {
      if (error instanceof SessionNotFoundError) sendJson(response, 404, { error: error.message });
      else throw error;
    }
    return;
  }
  if (method === "POST" && url.pathname.startsWith("/api/approvals/")) {
    const id = decodeURIComponent(url.pathname.slice("/api/approvals/".length));
    if (!options.broker) {
      sendJson(response, 404, { error: "approvals are disabled" });
      return;
    }
    let body: Record<string, unknown>;
    try {
      body = await readJson(request, 64 * 1024);
    } catch (error) {
      sendJson(response, 400, { error: messageOf(error) });
      return;
    }
    const decision = body.decision;
    if (decision !== "allow" && decision !== "always" && decision !== "deny") {
      sendJson(response, 400, { error: 'decision must be "allow", "always" or "deny"' });
      return;
    }
    if (!options.broker.resolve(id, decision)) {
      sendJson(response, 404, { error: "unknown or expired approval" });
      return;
    }
    sendJson(response, 200, { ok: true, id, decision });
    return;
  }
  if (method === "POST" && url.pathname === "/api/run") {
    await runStream(request, response, options, activeSessions);
    return;
  }
  sendJson(response, 404, { error: "not found" });
}

async function runStream(
  request: IncomingMessage,
  response: ServerResponse,
  options: BytServerOptions,
  activeSessions: Set<string>,
): Promise<void> {
  let body: Record<string, unknown>;
  try {
    body = await readJson(request, options.maxBodyBytes ?? RUN_BODY_LIMIT);
  } catch (error) {
    sendJson(response, 400, { error: messageOf(error) });
    return;
  }
  const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
  if (!prompt) {
    sendJson(response, 400, { error: "prompt is required" });
    return;
  }
  let images: ImageInput[];
  try {
    images = parseRunImages(body.images);
  } catch (error) {
    sendJson(response, 400, { error: messageOf(error) });
    return;
  }
  const requestedModel = typeof body.model === "string" ? body.model.trim() : "";
  if (requestedModel.length > 200) {
    sendJson(response, 400, { error: "model name is too long" });
    return;
  }
  const effectiveModel = requestedModel || options.harness.model;

  let effectivePrompt = prompt;
  try {
    const { commands } = await discoverCommands({ workspace: options.harness.workspace.root });
    const matched = matchCommand(effectivePrompt, commands);
    if (matched) effectivePrompt = expandCommand(matched.command, matched.args);
    const expanded = await expandMentions(effectivePrompt, {
      workspace: options.harness.workspace.root,
    });
    effectivePrompt = expanded.text;
  } catch (error) {
    sendJson(response, 400, { error: messageOf(error) });
    return;
  }

  const requestedSession =
    typeof body.sessionId === "string"
      ? body.sessionId
      : typeof body.session === "string"
        ? body.session
        : undefined;
  let sessionId = requestedSession;
  if (sessionId !== undefined && !options.sessionStore) {
    sendJson(response, 400, { error: "sessions are disabled" });
    return;
  }
  if (sessionId !== undefined && options.sessionStore) {
    try {
      await options.sessionStore.loadMeta(sessionId);
    } catch (error) {
      if (error instanceof SessionNotFoundError) sendJson(response, 404, { error: error.message });
      else throw error;
      return;
    }
  }
  if (sessionId === undefined && options.sessionStore && options.defaultSession !== false) {
    const meta = await options.sessionStore.create({
      workspace: options.harness.workspace.root,
      model: options.harness.model,
      title: prompt,
    });
    sessionId = meta.id;
  }

  await streamRun(options, activeSessions, response, {
    ...(sessionId !== undefined ? { sessionId } : {}),
    effectiveModel,
    run: (signal) =>
      options.harness.stream(effectivePrompt, {
        sessionId,
        signal,
        ...(requestedModel ? { model: requestedModel } : {}),
        ...(images.length > 0 ? { images } : {}),
      }),
  });
}

interface StreamRunSpec {
  sessionId?: string;
  effectiveModel: string;
  meta?: Record<string, unknown>;
  run: (signal: AbortSignal) => AsyncGenerator<AgentEvent, void, void>;
}

/** Shared SSE plumbing for a new run and for resuming an interrupted one. */
async function streamRun(
  options: BytServerOptions,
  activeSessions: Set<string>,
  response: ServerResponse,
  spec: StreamRunSpec,
): Promise<void> {
  const { sessionId, effectiveModel } = spec;
  if (sessionId !== undefined) {
    if (activeSessions.has(sessionId)) {
      sendJson(response, 409, { error: "session is already running" });
      return;
    }
    activeSessions.add(sessionId);
  }

  const controller = new AbortController();
  let finished = false;
  response.on("close", () => {
    if (sessionId !== undefined) activeSessions.delete(sessionId);
    options.broker?.denyFor(response);
    if (!finished) controller.abort();
  });
  response.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-store",
    connection: "keep-alive",
    "x-accel-buffering": "no",
  });
  response.flushHeaders();
  writeEvent(response, "meta", {
    session: sessionId ?? null,
    model: effectiveModel,
    workspace: options.harness.workspace.root,
    ...(spec.meta ?? {}),
  });

  try {
    const consume = async (): Promise<void> => {
      for await (const event of spec.run(controller.signal)) {
        if (response.writableEnded) break;
        if (event.type === "done") {
          writeEvent(response, "done", { session: sessionId ?? null });
        } else if (event.type === "error") {
          writeEvent(response, "error", { message: event.error.message, name: event.error.name });
        } else if (event.type === "usage") {
          writeEvent(response, "usage", {
            ...event,
            cost: costOf(event.usage, effectiveModel, options.pricing) ?? null,
          });
        } else {
          writeEvent(response, event.type, event);
        }
      }
    };
    await (options.broker ? options.broker.run(response, consume) : consume());
  } catch (error) {
    if (!response.writableEnded) writeEvent(response, "error", { message: messageOf(error) });
  } finally {
    finished = true;
    if (sessionId !== undefined) activeSessions.delete(sessionId);
    if (!response.writableEnded) response.end();
  }
}

function summarizeRun(state: RunState) {
  const calls = Object.values(state.calls);
  return {
    runId: state.runId,
    status: state.status,
    model: state.model,
    prompt: state.prompt,
    startedAt: state.startedAt,
    updatedAt: state.updatedAt,
    totalTokens: state.totalTokens,
    ...(state.error !== undefined ? { error: state.error } : {}),
    imageCount: state.images?.length ?? 0,
    calls: {
      total: calls.length,
      completed: calls.filter((call) => call.status === "completed").length,
      inFlight: calls.filter((call) => call.status === "started").length,
      pending: calls.filter((call) => call.status === "pending").length,
    },
  };
}

/** Validate image data URLs from a web request; only inline raster formats are accepted. */
export function parseRunImages(value: unknown): ImageInput[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error("images must be an array");
  if (value.length > MAX_RUN_IMAGES) {
    throw new Error(`at most ${MAX_RUN_IMAGES} images are supported`);
  }
  return value.map((item, index) => {
    if (typeof item !== "string") throw new Error(`images[${index}] must be a data URL string`);
    const match = IMAGE_DATA_URL.exec(item);
    if (!match) {
      throw new Error(`images[${index}] must be a png, jpeg, webp or gif data URL`);
    }
    const bytes = Buffer.byteLength(match[2]!, "base64");
    if (bytes === 0) throw new Error(`images[${index}] is empty`);
    if (bytes > MAX_RUN_IMAGE_BYTES) {
      throw new Error(
        `images[${index}] is too large (${bytes} bytes; max ${MAX_RUN_IMAGE_BYTES})`,
      );
    }
    return { url: item };
  });
}

function writeEvent(response: ServerResponse, event: string, data: unknown): void {
  response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

async function readJson(request: IncomingMessage, maxBytes = 1_000_000): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of request) {
    const buffer = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    total += buffer.length;
    if (total > maxBytes) throw new Error(`request body exceeds ${maxBytes} bytes`);
    chunks.push(buffer);
  }
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (!text) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("request body must be valid JSON");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("request body must be a JSON object");
  }
  return parsed as Record<string, unknown>;
}

function sendJson(response: ServerResponse, status: number, value: unknown): void {
  if (response.writableEnded) return;
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  response.end(`${JSON.stringify(value)}\n`);
}

function setSecurityHeaders(response: ServerResponse): void {
  response.setHeader("x-content-type-options", "nosniff");
  response.setHeader("referrer-policy", "no-referrer");
  response.setHeader(
    "content-security-policy",
    "default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'",
  );
}

function isAuthorized(request: IncomingMessage, token: string): boolean {
  const header = request.headers.authorization;
  const provided = header?.startsWith("Bearer ") ? header.slice("Bearer ".length) : request.headers["x-byt-token"];
  if (typeof provided !== "string") return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
