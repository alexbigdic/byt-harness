import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { z } from "zod";
import { Harness } from "../harness.js";
import type { ChatRequest, Provider, StreamEvent } from "../providers/types.js";
import { newRunState } from "../session/run-state.js";
import { SessionStore } from "../session/store.js";
import { createTempWorkspace } from "../test-helpers.js";
import { defineTool } from "../tools/types.js";
import { createBytServer } from "./app.js";

class RecoveringProvider implements Provider {
  readonly name = "recovering";
  readonly requests: ChatRequest[] = [];

  async *stream(request: ChatRequest): AsyncGenerator<StreamEvent, void, void> {
    this.requests.push(request);
    if (this.requests.length === 1) {
      yield {
        type: "tool_call_delta",
        index: 0,
        id: "call_1",
        name: "mutate",
        argumentsDelta: '{"text":"go"}',
      };
      yield { type: "finish", reason: "tool_calls" };
      return;
    }
    if (this.requests.length === 2) throw new Error("connection lost");
    yield { type: "text_delta", text: this.requests.length === 3 ? "recovered" : "next" };
    yield { type: "finish", reason: "stop" };
  }
}

test("HTTP session reports an interrupted run and resumes it without repeating the tool", async () => {
  const workspace = await createTempWorkspace();
  const sessions = await createTempWorkspace();
  const store = new SessionStore(sessions.root);
  let writes = 0;
  const mutate = defineTool({
    name: "mutate",
    description: "Side effect",
    readOnly: false,
    parameters: z.object({ text: z.string() }),
    async execute() {
      writes += 1;
      return "written";
    },
  });
  const provider = new RecoveringProvider();
  const harness = new Harness({
    provider,
    model: "test-model",
    workspace: workspace.root,
    registry: [mutate],
    permission: { mode: "yolo" },
    sessionStore: store,
  });
  const server = createBytServer({ harness, sessionStore: store });
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const base = `http://127.0.0.1:${address.port}`;

    const created = (await (
      await fetch(`${base}/api/sessions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: "resume me" }),
      })
    ).json()) as { id: string };
    const id = created.id;

    const run = await fetch(`${base}/api/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId: id, prompt: "do the task" }),
    });
    assert.equal(run.status, 200);
    const runBody = await run.text();
    assert.match(runBody, /event: error/);
    assert.match(runBody, /connection lost/);
    assert.equal(writes, 1);

    const interrupted = (await (await fetch(`${base}/api/sessions/${id}`)).json()) as {
      run: {
        status: string;
        prompt: string;
        model: string;
        totalTokens: number;
        calls: { completed: number; total: number; inFlight: number; pending: number };
        error?: string;
      } | null;
    };
    assert.ok(interrupted.run);
    assert.equal(interrupted.run.status, "interrupted");
    assert.equal(interrupted.run.prompt, "do the task");
    assert.equal(interrupted.run.model, "test-model");
    assert.equal(interrupted.run.calls.completed, 1);
    assert.equal(interrupted.run.calls.total, 1);
    assert.equal(interrupted.run.calls.inFlight, 0);
    assert.equal(interrupted.run.calls.pending, 0);
    assert.match(interrupted.run.error ?? "", /connection lost/);

    const resumed = await fetch(`${base}/api/sessions/${id}/resume`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "other-model" }),
    });
    assert.equal(resumed.status, 200);
    assert.match(resumed.headers.get("content-type") ?? "", /text\/event-stream/);
    const resumeBody = await resumed.text();
    assert.match(resumeBody, /"resumed":true/);
    assert.match(resumeBody, /"model":"other-model"/);
    assert.match(resumeBody, /"text":"recovered"/);
    assert.match(resumeBody, /event: done/);
    assert.equal(writes, 1);
    assert.equal(provider.requests.length, 3);
    assert.equal(provider.requests[2]?.model, "other-model");
    const toolMessages = provider.requests[2]!.messages.filter((message) => message.role === "tool");
    assert.equal(toolMessages.length, 1);
    assert.equal(toolMessages[0]?.content, "written");

    const finished = (await (await fetch(`${base}/api/sessions/${id}`)).json()) as {
      run: unknown;
      messages: Array<{ role: string; content?: string | null }>;
    };
    assert.equal(finished.run, null);
    assert.equal(finished.messages.at(-1)?.content, "recovered");

    const again = await fetch(`${base}/api/sessions/${id}/resume`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    assert.equal(again.status, 409);
    const againBody = (await again.json()) as { error: string };
    assert.match(againBody.error, /no interrupted run/);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await workspace.cleanup();
    await sessions.cleanup();
  }
});

test("HTTP session ignores a stale checkpoint and refuses to resume it", async () => {
  const workspace = await createTempWorkspace();
  const sessions = await createTempWorkspace();
  const store = new SessionStore(sessions.root);
  const harness = new Harness({
    provider: new RecoveringProvider(),
    model: "test-model",
    workspace: workspace.root,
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
    const stale = await store.create({
      workspace: workspace.root,
      model: "test-model",
      title: "stale",
    });
    await store.append(stale.id, { role: "user", content: "different prompt" });
    await store.saveRunState(
      stale.id,
      newRunState({
        sessionId: stale.id,
        model: "test-model",
        prompt: "the original prompt",
        transcriptLength: 0,
        runId: "run-stale",
      }),
    );
    const detail = (await (await fetch(`${base}/api/sessions/${stale.id}`)).json()) as {
      run: unknown;
    };
    assert.equal(detail.run, null);
    const response = await fetch(`${base}/api/sessions/${stale.id}/resume`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    assert.equal(response.status, 409);
    assert.match(((await response.json()) as { error: string }).error, /no interrupted run/);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await workspace.cleanup();
    await sessions.cleanup();
  }
});
