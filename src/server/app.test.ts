import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { Harness } from "../harness.js";
import { SessionStore } from "../session/store.js";
import { createTempWorkspace, ScriptedProvider } from "../test-helpers.js";
import type { Provider } from "../providers/types.js";
import { createBytServer } from "./app.js";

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
  const server = createBytServer({ harness, sessionStore: store });
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const base = `http://127.0.0.1:${address.port}`;

    const health = await fetch(`${base}/api/health`);
    assert.equal(health.status, 200);
    const healthBody = (await health.json()) as { ok: boolean; mode: string };
    assert.equal(healthBody.ok, true);
    assert.equal(healthBody.mode, "read-only");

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
