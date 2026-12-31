import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { Harness } from "../harness.js";
import { SessionStore } from "../session/store.js";
import { createTempWorkspace, ScriptedProvider } from "../test-helpers.js";
import type { Provider } from "../providers/types.js";
import { createBytServer } from "./app.js";
import { ApprovalBroker } from "./approvals.js";

test("HTTP server exposes health, UI, and an SSE run", async () => {
  const workspace = await createTempWorkspace();
  const sessions = await createTempWorkspace();
  const store = new SessionStore(sessions.root);
  const harness = new Harness({
    provider: new ScriptedProvider([
      [
        { type: "text_delta", text: "hello " },
        { type: "text_delta", text: "web" },
        { type: "finish", reason: "stop" },
      ],
    ]),
    model: "test-model",
    workspace: workspace.root,
    registry: [],
    permission: { mode: "read-only" },
    sessionStore: store,
  });
  const pricing = { "test-model": { input: 1.5, output: 6 } };
  const server = createBytServer({ harness, sessionStore: store, pricing });
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const base = `http://127.0.0.1:${address.port}`;

    const health = await fetch(`${base}/api/health`);
    assert.equal(health.status, 200);
    const healthBody = (await health.json()) as {
      ok: boolean;
      mode: string;
      contextWindow: number;
      maxTurns: number;
      toolCount: number;
      models: string[];
      pricing: Record<string, { input: number; output: number }>;
    };
    assert.equal(healthBody.ok, true);
    assert.equal(healthBody.mode, "read-only");
    assert.equal(healthBody.contextWindow, harness.contextWindow);
    assert.equal(healthBody.maxTurns, harness.maxTurns);
    assert.equal(typeof healthBody.toolCount, "number");
    assert.ok(healthBody.models.includes("test-model"));
    assert.deepEqual(healthBody.pricing, pricing);

    const html = await (await fetch(`${base}/`)).text();
    assert.match(html, /id="send"/);
    assert.match(html, /byt/);

    const run = await fetch(`${base}/api/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: "hi" }),
    });
    assert.equal(run.status, 200);
    assert.match(run.headers.get("content-type") ?? "", /text\/event-stream/);
    const body = await run.text();
    assert.match(body, /event: meta/);
    assert.match(body, /"text":"hello "/);
    assert.match(body, /event: done/);
    const metaLine = body.split("\n").find((line) => line.startsWith("data: ") && line.includes('"session"'));
    assert.ok(metaLine);
    const meta = JSON.parse(metaLine.slice(6)) as { session: string };
    assert.ok(meta.session);

    const list = (await (await fetch(`${base}/api/sessions`)).json()) as {
      sessions: Array<{ id: string }>;
    };
    assert.equal(list.sessions.length, 1);
    assert.equal(list.sessions[0]?.id, meta.session);

    const detail = (await (await fetch(`${base}/api/sessions/${meta.session}`)).json()) as {
      messages: Array<{ role: string; content: string | null }>;
    };
    assert.ok(detail.messages.some((message) => message.role === "assistant" && message.content === "hello web"));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await workspace.cleanup();
    await sessions.cleanup();
  }
});

test("HTTP server rejects empty prompts", async () => {
  const workspace = await createTempWorkspace();
  const harness = new Harness({
    provider: new ScriptedProvider([[]]),
    model: "test-model",
    workspace: workspace.root,
    registry: [],
    permission: { mode: "read-only" },
  });
  const server = createBytServer({ harness, sessionStore: null });
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const response = await fetch(`http://127.0.0.1:${address.port}/api/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: "" }),
    });
    assert.equal(response.status, 400);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await workspace.cleanup();
  }
});

test("HTTP server enforces a bearer token on /api routes", async () => {
  const workspace = await createTempWorkspace();
  const harness = new Harness({
    provider: new ScriptedProvider([[]]),
    model: "test-model",
    workspace: workspace.root,
    registry: [],
    permission: { mode: "read-only" },
  });
  const server = createBytServer({ harness, sessionStore: null, token: "secret-token" });
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const base = `http://127.0.0.1:${address.port}`;

    assert.equal((await fetch(`${base}/api/health`)).status, 401);
    assert.equal((await fetch(`${base}/api/health`, { headers: { authorization: "Bearer wrong" } })).status, 401);
    const ok = await fetch(`${base}/api/health`, { headers: { authorization: "Bearer secret-token" } });
    assert.equal(ok.status, 200);
    assert.equal((await fetch(`${base}/`, { headers: { authorization: "Bearer secret-token" } })).status, 200);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await workspace.cleanup();
  }
});

class SlowProvider implements Provider {
  readonly name = "slow";
  async *stream(): AsyncGenerator<{ type: "finish"; reason: string }> {
    await new Promise((resolve) => setTimeout(resolve, 100));
    yield { type: "finish", reason: "stop" };
  }
}

test("HTTP server rejects concurrent runs for one session", async () => {
  const workspace = await createTempWorkspace();
  const sessions = await createTempWorkspace();
  const store = new SessionStore(sessions.root);
  const harness = new Harness({
    provider: new SlowProvider(),
    model: "test-model",
    workspace: workspace.root,
    registry: [],
    permission: { mode: "read-only" },
    sessionStore: store,
  });
  const server = createBytServer({ harness, sessionStore: store });
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const base = `http://127.0.0.1:${address.port}`;
    const meta = (await (await fetch(`${base}/api/sessions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "concurrent" }),
    })).json()) as { id: string };

    const run = (prompt: string) =>
      fetch(`${base}/api/run`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ prompt, sessionId: meta.id }),
      });
    const first = run("first");
    await new Promise((resolve) => setTimeout(resolve, 20));
    const second = await run("second");
    assert.equal(second.status, 409);
    const firstResponse = await first;
    assert.equal(firstResponse.status, 200);
    await firstResponse.text();
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await workspace.cleanup();
    await sessions.cleanup();
  }
});

test("HTTP run accepts the legacy session field", async () => {
  const workspace = await createTempWorkspace();
  const sessions = await createTempWorkspace();
  const store = new SessionStore(sessions.root);
  const harness = new Harness({
    provider: new ScriptedProvider([
      [{ type: "text_delta", text: "first" }, { type: "finish", reason: "stop" }],
      [{ type: "text_delta", text: "second" }, { type: "finish", reason: "stop" }],
    ]),
    model: "test-model",
    workspace: workspace.root,
    registry: [],
    permission: { mode: "read-only" },
    sessionStore: store,
  });
  const server = createBytServer({ harness, sessionStore: store });
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const base = `http://127.0.0.1:${address.port}`;
    const first = await (await fetch(`${base}/api/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: "first" }),
    })).text();
    const metaLine = first.split("\n").find((line) => line.startsWith("data: ") && line.includes('"session"'));
    assert.ok(metaLine);
    const sessionId = (JSON.parse(metaLine.slice(6)) as { session: string }).session;
    const second = await (await fetch(`${base}/api/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: "second", session: sessionId }),
    })).text();
    assert.match(second, new RegExp(`"session":"${sessionId}"`));
    const detail = (await (await fetch(`${base}/api/sessions/${sessionId}`)).json()) as {
      messages: Array<{ role: string }>;
    };
    assert.equal(detail.messages.length, 4);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await workspace.cleanup();
    await sessions.cleanup();
  }
});

test("HTTP sessions are returned newest-first", async () => {
  const workspace = await createTempWorkspace();
  const sessions = await createTempWorkspace();
  const store = new SessionStore(sessions.root);
  const harness = new Harness({
    provider: new ScriptedProvider([[]]),
    model: "test-model",
    workspace: workspace.root,
    registry: [],
    permission: { mode: "read-only" },
    sessionStore: store,
  });
  const server = createBytServer({ harness, sessionStore: store });
  const wsRoot = harness.workspace.root;
  try {
    await store.create({ workspace: wsRoot, model: "m", title: "older" });
    await new Promise((resolve) => setTimeout(resolve, 5));
    await store.create({ workspace: wsRoot, model: "m", title: "newest" });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const body = (await (await fetch(`http://127.0.0.1:${address.port}/api/sessions`)).json()) as {
      sessions: Array<{ title: string }>;
    };
    assert.equal(body.sessions[0]?.title, "newest");
    assert.ok(body.sessions.length >= 2);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await workspace.cleanup();
    await sessions.cleanup();
  }
});

test("HTTP session search returns workspace-scoped hits with snippets and validates input", async () => {
  const workspace = await createTempWorkspace();
  const sessions = await createTempWorkspace();
  const store = new SessionStore(sessions.root);
  const harness = new Harness({
    provider: new ScriptedProvider([[]]),
    model: "test-model",
    workspace: workspace.root,
    registry: [],
    permission: { mode: "read-only" },
    sessionStore: store,
  });
  const server = createBytServer({ harness, sessionStore: store });
  const wsRoot = harness.workspace.root;
  try {
    const match = await store.create({ workspace: wsRoot, model: "m", title: "rollback notes" });
    await store.append(match.id, { role: "user", content: "How do I roll back the parser?" });
    await store.append(match.id, {
      role: "assistant",
      content: "Redeploy the previous parser build after checking the rollback plan.",
    });
    const other = await store.create({ workspace: wsRoot, model: "m", title: "other topic" });
    await store.append(other.id, { role: "user", content: "Where should we eat lunch?" });
    const foreign = await store.create({ workspace: "/elsewhere", model: "m", title: "foreign rollback" });
    await store.append(foreign.id, { role: "user", content: "rollback deployment outside this workspace" });

    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const base = `http://127.0.0.1:${address.port}`;

    const response = await fetch(`${base}/api/sessions/search?q=${encodeURIComponent("rollback parser")}&limit=5`);
    assert.equal(response.status, 200);
    const body = (await response.json()) as {
      query: string;
      hits: Array<{
        meta: { id: string; title: string };
        score: number;
        snippet: string;
        messageIndex: number;
      }>;
    };
    assert.equal(body.query, "rollback parser");
    assert.equal(body.hits.length, 1);
    assert.equal(body.hits[0]?.meta.id, match.id);
    assert.equal(body.hits[0]?.meta.title, "rollback notes");
    assert.match(body.hits[0]?.snippet ?? "", /rollback|parser/i);
    assert.ok((body.hits[0]?.score ?? 0) > 0);
    assert.equal(typeof body.hits[0]?.messageIndex, "number");

    const limited = (await (await fetch(`${base}/api/sessions/search?q=rollback&limit=1`)).json()) as {
      hits: Array<{ meta: { id: string } }>;
    };
    assert.equal(limited.hits.length, 1);
    const empty = (await (await fetch(`${base}/api/sessions/search?q=zzzz-nothing`)).json()) as {
      hits: unknown[];
    };
    assert.deepEqual(empty.hits, []);

    for (const path of [
      "/api/sessions/search",
      "/api/sessions/search?q=%20%20",
      `/api/sessions/search?q=${"a".repeat(501)}`,
      "/api/sessions/search?q=rollback&limit=0",
      "/api/sessions/search?q=rollback&limit=51",
      "/api/sessions/search?q=rollback&limit=abc",
    ]) {
      const bad = await fetch(base + path);
      assert.equal(bad.status, 400, path);
      const error = (await bad.json()) as { error: string };
      assert.match(error.error, /query|limit/);
    }

    const disabled = createBytServer({ harness, sessionStore: null });
    disabled.listen(0, "127.0.0.1");
    await once(disabled, "listening");
    const disabledAddress = disabled.address();
    assert.ok(disabledAddress && typeof disabledAddress === "object");
    const disabledResponse = await fetch(
      `http://127.0.0.1:${disabledAddress.port}/api/sessions/search?q=rollback`,
    );
    assert.equal(disabledResponse.status, 400);
    assert.deepEqual(await disabledResponse.json(), { error: "sessions are disabled" });
    await new Promise<void>((resolve) => disabled.close(() => resolve()));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await workspace.cleanup();
    await sessions.cleanup();
  }
});


test("HTTP mention suggestions and command discovery endpoints", async () => {
  const workspace = await createTempWorkspace();
  try {
    await mkdir(join(workspace.root, "src"), { recursive: true });
    await mkdir(join(workspace.root, "docs"), { recursive: true });
    await mkdir(join(workspace.root, ".byt", "commands"), { recursive: true });
    await writeFile(join(workspace.root, "src", "harness.ts"), "export const harness = true;\n");
    await writeFile(join(workspace.root, "src", "server.ts"), "export const server = true;\n");
    await writeFile(join(workspace.root, "docs", "harness-guide.md"), "# harness guide\n");
    await writeFile(
      join(workspace.root, ".byt", "commands", "review-diff.md"),
      "---\ndescription: Review a diff\n---\nReview $ARGUMENTS carefully",
    );
    const harness = new Harness({
      provider: new ScriptedProvider([[]]),
      model: "test-model",
      workspace: workspace.root,
      registry: [],
      permission: { mode: "read-only" },
      sessionStore: null,
    });
    const server = createBytServer({ harness, sessionStore: null });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const base = `http://127.0.0.1:${address.port}`;

    const suggested = (await (
      await fetch(`${base}/api/mentions?q=har&limit=2`)
    ).json()) as { query: string; files: string[] };
    assert.equal(suggested.query, "har");
    assert.equal(suggested.files.length, 2);
    assert.equal(suggested.files[0], "src/harness.ts");
    assert.ok(suggested.files.includes("docs/harness-guide.md"));

    const limited = (await (await fetch(`${base}/api/mentions?q=har&limit=1`)).json()) as {
      files: string[];
    };
    assert.deepEqual(limited.files, ["src/harness.ts"]);
    const all = (await (await fetch(`${base}/api/mentions`)).json()) as {
      query: string;
      files: string[];
    };
    assert.equal(all.query, "");
    assert.ok(all.files.includes("src/server.ts"));
    assert.ok(all.files.every((file) => !file.startsWith(".byt/")));
    const missing = (await (
      await fetch(`${base}/api/mentions?q=zzzz-nothing`)
    ).json()) as { files: string[] };
    assert.deepEqual(missing.files, []);

    for (const path of [
      "/api/mentions?limit=0",
      "/api/mentions?limit=51",
      "/api/mentions?limit=abc",
      `/api/mentions?q=${"a".repeat(201)}`,
    ]) {
      const bad = await fetch(base + path);
      assert.equal(bad.status, 400, path);
      const error = (await bad.json()) as { error: string };
      assert.match(error.error, /query|limit/);
    }

    const discovered = (await (await fetch(`${base}/api/commands`)).json()) as {
      commands: Array<{ name: string; description: string; scope: string }>;
      warnings: string[];
    };
    const review = discovered.commands.find((command) => command.name === "review-diff");
    assert.deepEqual(review, {
      name: "review-diff",
      description: "Review a diff",
      scope: "workspace",
    });
    assert.ok(!("body" in (review as Record<string, unknown>)));
    assert.ok(Array.isArray(discovered.warnings));
    await new Promise<void>((resolve) => server.close(() => resolve()));
  } finally {
    await workspace.cleanup();
  }
});

test("HTTP export endpoint returns downloadable Markdown", async () => {
  const workspace = await createTempWorkspace();
  const sessions = await createTempWorkspace();
  const store = new SessionStore(sessions.root);
  const harness = new Harness({
    provider: new ScriptedProvider([
      [{ type: "text_delta", text: "hi" }, { type: "finish", reason: "stop" }],
    ]),
    model: "test-model",
    workspace: workspace.root,
    registry: [],
    permission: { mode: "read-only" },
    sessionStore: store,
  });
  const server = createBytServer({ harness, sessionStore: store });
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const base = `http://127.0.0.1:${address.port}`;
    const meta = await store.create({ workspace: workspace.root, model: "m", title: "Export me" });
    await store.append(meta.id, { role: "user", content: "Hello export" });
    await store.append(meta.id, { role: "assistant", content: "Exported!" });

    const response = await fetch(`${base}/api/sessions/${meta.id}/export`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type") ?? "", /text\/markdown/);
    assert.match(response.headers.get("content-disposition") ?? "", /attachment/);
    const body = await response.text();
    assert.match(body, /# Export me/);
    assert.match(body, /Hello export/);
    assert.match(body, /Exported!/);

    const missing = await fetch(`${base}/api/sessions/nope/export`);
    assert.equal(missing.status, 404);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await workspace.cleanup();
    await sessions.cleanup();
  }
});

const TINY_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PzWvWQAAAABJRU5ErkJggg==";

test("HTTP run forwards image data URLs and rejects invalid images", async () => {
  const workspace = await createTempWorkspace();
  try {
    const provider = new ScriptedProvider([
      [
        { type: "text_delta", text: "seen" },
        { type: "finish", reason: "stop" },
      ],
    ]);
    const harness = new Harness({
      provider,
      model: "test-model",
      workspace: workspace.root,
      registry: [],
      permission: { mode: "read-only" },
      sessionStore: null,
    });
    const server = createBytServer({ harness, sessionStore: null });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const base = `http://127.0.0.1:${address.port}`;

    const run = await fetch(`${base}/api/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: "what is this?", images: [TINY_PNG] }),
    });
    assert.equal(run.status, 200);
    await run.text();
    assert.deepEqual(provider.requests[0]?.messages[1]?.images, [{ url: TINY_PNG }]);

    for (const images of [
      ["http://example.com/cat.png"],
      [TINY_PNG, TINY_PNG, TINY_PNG, TINY_PNG, TINY_PNG],
      ["data:image/svg+xml;base64,PHN2Zz48L3N2Zz4="],
    ]) {
      const bad = await fetch(`${base}/api/run`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ prompt: "x", images }),
      });
      assert.equal(bad.status, 400, JSON.stringify(images).slice(0, 60));
    }

    const tooLarge = `data:image/png;base64,${Buffer.alloc(2 * 1024 * 1024 + 1).toString("base64")}`;
    const oversized = await fetch(`${base}/api/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: "x", images: [tooLarge] }),
    });
    assert.equal(oversized.status, 400);
    assert.match(await oversized.text(), /too large/);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  } finally {
    await workspace.cleanup();
  }
});

test("HTTP sessions can be renamed and deleted", async () => {
  const workspace = await createTempWorkspace();
  const sessions = await createTempWorkspace();
  try {
    const store = new SessionStore(sessions.root);
    const harness = new Harness({
      provider: new ScriptedProvider([]),
      model: "test-model",
      workspace: workspace.root,
      registry: [],
      permission: { mode: "read-only" },
      sessionStore: store,
    });
    const server = createBytServer({ harness, sessionStore: store });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const base = `http://127.0.0.1:${address.port}`;

    const created = await fetch(`${base}/api/sessions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "first" }),
    });
    assert.equal(created.status, 201);
    const meta = (await created.json()) as { id: string };

    const renamed = await fetch(`${base}/api/sessions/${meta.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "renamed" }),
    });
    assert.equal(renamed.status, 200);
    assert.equal(((await renamed.json()) as { title: string }).title, "renamed");
    assert.equal((await store.loadMeta(meta.id)).title, "renamed");

    const missingTitle = await fetch(`${base}/api/sessions/${meta.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(missingTitle.status, 400);

    const deleted = await fetch(`${base}/api/sessions/${meta.id}`, { method: "DELETE" });
    assert.equal(deleted.status, 204);
    const gone = await fetch(`${base}/api/sessions/${meta.id}`);
    assert.equal(gone.status, 404);
    const missing = await fetch(`${base}/api/sessions/${meta.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "x" }),
    });
    assert.equal(missing.status, 404);

    await new Promise<void>((resolve) => server.close(() => resolve()));
  } finally {
    await workspace.cleanup();
    await sessions.cleanup();
  }
});

test("HTTP approval flow allows a gated tool call", async () => {
  const workspace = await createTempWorkspace();
  try {
    const provider = new ScriptedProvider([
      [
        {
          type: "tool_call_delta",
          index: 0,
          id: "call_1",
          name: "write_file",
          argumentsDelta: JSON.stringify({ path: "approved.txt", content: "ok" }),
        },
        { type: "finish", reason: "tool_calls" },
      ],
      [
        { type: "text_delta", text: "written" },
        { type: "finish", reason: "stop" },
      ],
    ]);
    const harness = new Harness({
      provider,
      model: "test-model",
      workspace: workspace.root,
      permission: { mode: "ask" },
      sessionStore: null,
    });
    const broker = new ApprovalBroker({ timeoutMs: 10_000 });
    const server = createBytServer({ harness, sessionStore: null, broker });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const base = `http://127.0.0.1:${address.port}`;

    const response = await fetch(`${base}/api/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: "write it" }),
    });
    assert.equal(response.status, 200);
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let approvalId: string | undefined;
    while (approvalId === undefined) {
      const { value, done } = await reader.read();
      assert.equal(done, false, "stream ended before an approval request");
      buffer += decoder.decode(value, { stream: true });
      const index = buffer.indexOf("event: approval");
      if (index >= 0) {
        const match = /"id":"([^"]+)"/.exec(buffer.slice(index));
        if (match) approvalId = match[1];
      }
    }

    const post = (id: string, decision: string) =>
      fetch(`${base}/api/approvals/${id}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ decision }),
      });
    assert.equal((await post(approvalId, "maybe")).status, 400);
    assert.equal((await post("unknown-approval", "allow")).status, 404);
    assert.equal((await post(approvalId, "allow")).status, 200);
    assert.equal((await post(approvalId, "deny")).status, 404);

    while (true) {
      const { done } = await reader.read();
      if (done) break;
    }
    assert.equal(await readFile(join(workspace.root, "approved.txt"), "utf8"), "ok");
    await new Promise<void>((resolve) => server.close(() => resolve()));
  } finally {
    await workspace.cleanup();
  }
});

test("HTTP sessions can be forked", async () => {
  const workspace = await createTempWorkspace();
  const sessions = await createTempWorkspace();
  try {
    const store = new SessionStore(sessions.root);
    const source = await store.create({ workspace: workspace.root, model: "m", title: "source" });
    await store.append(source.id, { role: "user", content: "hello" });
    const harness = new Harness({
      provider: new ScriptedProvider([]),
      model: "test-model",
      workspace: workspace.root,
      registry: [],
      permission: { mode: "read-only" },
      sessionStore: store,
    });
    const server = createBytServer({ harness, sessionStore: store });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const base = `http://127.0.0.1:${address.port}`;

    const created = await fetch(`${base}/api/sessions/${source.id}/fork`, { method: "POST" });
    assert.equal(created.status, 201);
    const forked = (await created.json()) as { id: string; title: string };
    assert.notEqual(forked.id, source.id);
    assert.equal(forked.title, "source (fork)");
    assert.equal((await store.load(forked.id)).messages.length, 1);

    const missing = await fetch(`${base}/api/sessions/nope/fork`, { method: "POST" });
    assert.equal(missing.status, 404);

    await new Promise<void>((resolve) => server.close(() => resolve()));
  } finally {
    await workspace.cleanup();
    await sessions.cleanup();
  }
});

test("HTTP sessions auto-title, pin-sort and fork at a message boundary", async () => {
  const workspace = await createTempWorkspace();
  const sessions = await createTempWorkspace();
  try {
    const store = new SessionStore(sessions.root);
    const harness = new Harness({
      provider: new ScriptedProvider([]),
      model: "test-model",
      workspace: workspace.root,
      registry: [],
      permission: { mode: "read-only" },
      sessionStore: store,
    });
    const server = createBytServer({ harness, sessionStore: store });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const base = `http://127.0.0.1:${address.port}`;
    const wsRoot = harness.workspace.root;

    const older = await store.create({ workspace: wsRoot, model: "m", title: "web session" });
    await store.append(older.id, { role: "user", content: "Fix the **parser** bug\nwith backoff" });
    await store.append(older.id, { role: "assistant", content: "Done." });
    await new Promise((resolve) => setTimeout(resolve, 5));
    const newer = await store.create({ workspace: wsRoot, model: "m", title: "newer" });

    const initial = (await (await fetch(`${base}/api/sessions`)).json()) as {
      sessions: Array<{ id: string; title: string; pinned?: boolean }>;
    };
    assert.deepEqual(initial.sessions.map((session) => session.id), [newer.id, older.id]);
    assert.equal(initial.sessions[1]?.title, "Fix the parser bug");

    const pinned = await fetch(`${base}/api/sessions/${older.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pinned: true }),
    });
    assert.equal(pinned.status, 200);
    assert.equal(((await pinned.json()) as { pinned: boolean }).pinned, true);
    const ordered = (await (await fetch(`${base}/api/sessions`)).json()) as {
      sessions: Array<{ id: string; pinned?: boolean }>;
    };
    assert.deepEqual(ordered.sessions.map((session) => session.id), [older.id, newer.id]);
    assert.equal(ordered.sessions[0]?.pinned, true);

    const search = (await (
      await fetch(`${base}/api/sessions/search?q=parser`)
    ).json()) as { hits: Array<{ meta: { id: string; pinned?: boolean } }> };
    assert.equal(search.hits[0]?.meta.id, older.id);
    assert.equal(search.hits[0]?.meta.pinned, true);

    for (const body of [{ pinned: "yes" }, { title: "   " }, {}]) {
      const bad = await fetch(`${base}/api/sessions/${older.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      assert.equal(bad.status, 400, JSON.stringify(body));
    }

    const fork = await fetch(`${base}/api/sessions/${older.id}/fork`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ atMessage: 1, title: "branch one" }),
    });
    assert.equal(fork.status, 201);
    const branch = (await fork.json()) as { id: string; title: string };
    assert.equal(branch.title, "branch one");
    const loaded = await store.load(branch.id);
    assert.deepEqual(
      loaded.messages.map((message) => message.role),
      ["user"],
    );
    const badFork = await fetch(`${base}/api/sessions/${older.id}/fork`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ atMessage: -1 }),
    });
    assert.equal(badFork.status, 400);

    await new Promise<void>((resolve) => server.close(() => resolve()));
  } finally {
    await workspace.cleanup();
    await sessions.cleanup();
  }
});

test("HTTP skills endpoints list, read, approve and reject drafts", async () => {
  const workspace = await createTempWorkspace();
  try {
    const { mkdir, writeFile } = await import("node:fs/promises");
    const drafts = join(workspace.root, ".byt", "skills", ".drafts", "demo-skill");
    await mkdir(drafts, { recursive: true });
    await writeFile(
      join(drafts, "SKILL.md"),
      "---\nname: demo-skill\ndescription: A demo\ntstatus: draft\nstatus: draft\nconfidence: 0.8\n---\n## Steps\n1. Demo.\n",
    );
    const harness = new Harness({
      provider: new ScriptedProvider([]),
      model: "test-model",
      workspace: workspace.root,
      registry: [],
      permission: { mode: "read-only" },
    });
    const server = createBytServer({ harness, sessionStore: null });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const base = `http://127.0.0.1:${address.port}`;

    const listed = (await (await fetch(`${base}/api/skills`)).json()) as {
      skills: Array<{ name: string }>;
      drafts: Array<{ name: string; confidence: string }>;
    };
    assert.deepEqual(listed.skills, []);
    assert.equal(listed.drafts.length, 1);
    assert.equal(listed.drafts[0]!.name, "demo-skill");
    assert.equal(listed.drafts[0]!.confidence, "0.8");

    const detail = (await (await fetch(`${base}/api/skills/demo-skill`)).json()) as {
      content: string;
    };
    assert.match(detail.content, /## Steps/);
    assert.equal((await fetch(`${base}/api/skills/missing`)).status, 404);

    const approved = await fetch(`${base}/api/skills/demo-skill/approve`, { method: "POST" });
    assert.equal(approved.status, 200);
    assert.equal(((await approved.json()) as { name: string }).name, "demo-skill");
    const after = (await (await fetch(`${base}/api/skills`)).json()) as {
      skills: Array<{ name: string }>;
      drafts: unknown[];
    };
    assert.deepEqual(after.skills.map((skill) => skill.name), ["demo-skill"]);
    assert.equal(after.drafts.length, 0);

    const rejected = await fetch(`${base}/api/skills/demo-skill/reject`, { method: "POST" });
    assert.equal(rejected.status, 404);

    await new Promise<void>((resolve) => server.close(() => resolve()));
  } finally {
    await workspace.cleanup();
  }
});

test("HTTP run expands custom commands and @file mentions", async () => {
  const workspace = await createTempWorkspace();
  try {
    const { mkdir, writeFile } = await import("node:fs/promises");
    await mkdir(join(workspace.root, ".byt", "commands"), { recursive: true });
    await writeFile(
      join(workspace.root, ".byt", "commands", "review.md"),
      "---\ndescription: Review code\n---\nReview $1 carefully.",
    );
    await writeFile(join(workspace.root, "notes.md"), "# Notes\n\n- first item\n");
    const provider = new ScriptedProvider([
      [{ type: "text_delta", text: "done" }, { type: "finish", reason: "stop" }],
    ]);
    const harness = new Harness({
      provider,
      model: "test-model",
      workspace: workspace.root,
      registry: [],
      permission: { mode: "read-only" },
      sessionStore: null,
    });
    const server = createBytServer({ harness, sessionStore: null });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const base = `http://127.0.0.1:${address.port}`;

    const response = await fetch(`${base}/api/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: "/review @notes.md" }),
    });
    assert.equal(response.status, 200);
    await response.text();
    const user = provider.requests[0]!.messages.find((message) => message.role === "user")!;
    assert.match(user.content ?? "", /^Review @notes\.md carefully\./);
    assert.match(user.content ?? "", /<referenced_file path="notes\.md">\n# Notes\n\n- first item\n<\/referenced_file>/);

    await new Promise<void>((resolve) => server.close(() => resolve()));
  } finally {
    await workspace.cleanup();
  }
});

test("HTTP run accepts a model override and annotates usage with cost", async () => {
  const workspace = await createTempWorkspace();
  try {
    const provider = new ScriptedProvider([
      [
        { type: "text_delta", text: "ok" },
        { type: "usage", usage: { promptTokens: 1_000_000, completionTokens: 0, totalTokens: 1_000_000 } },
        { type: "finish", reason: "stop" },
      ],
    ]);
    const harness = new Harness({
      provider,
      model: "default-model",
      workspace: workspace.root,
      registry: [],
      permission: { mode: "read-only" },
      sessionStore: null,
    });
    const server = createBytServer({
      harness,
      sessionStore: null,
      pricing: { "override-model": { input: 3, output: 15 } },
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const base = `http://127.0.0.1:${address.port}`;

    const response = await fetch(`${base}/api/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: "hi", model: "override-model" }),
    });
    assert.equal(response.status, 200);
    const body = await response.text();
    assert.equal(provider.requests[0]!.model, "override-model");
    const meta = body.split("\n").find((line) => line.startsWith("data: ") && line.includes('"model"'));
    assert.match(meta ?? "", /"model":"override-model"/);
    const usage = body.split("\n").find((line) => line.startsWith("data: ") && line.includes('"totalTokens"'));
    assert.match(usage ?? "", /"cost":3\b/);

    const fallback = await fetch(`${base}/api/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: "hi" }),
    });
    assert.equal(fallback.status, 200);
    await fallback.text();
    assert.equal(provider.requests[1]!.model, "default-model");

    await new Promise<void>((resolve) => server.close(() => resolve()));
  } finally {
    await workspace.cleanup();
  }
});
