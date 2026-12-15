import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { openCodeSessionHeaders, OpenAIProvider, ProviderHttpError } from "./openai.js";
import type { StreamEvent } from "./types.js";

interface MockServer {
  url: string;
  requests: Array<{ headers: IncomingMessage["headers"]; body: Record<string, unknown> }>;
  close: () => Promise<void>;
}

async function startMockServer(
  handler: (request: IncomingMessage, response: ServerResponse, index: number) => void,
): Promise<MockServer> {
  const requests: MockServer["requests"] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
      requests.push({ headers: request.headers, body });
      handler(request, response, requests.length - 1);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/v1`,
    requests,
    close: () => new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    }),
  };
}

function sse(response: ServerResponse, payloads: string[]): void {
  response.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-cache",
    connection: "keep-alive",
  });
  for (const payload of payloads) response.write(`data: ${payload}\n\n`);
  response.end("data: [DONE]\n\n");
}

async function collect(provider: OpenAIProvider, model = "test-model"): Promise<StreamEvent[]> {
  const events: StreamEvent[] = [];
  for await (const event of provider.stream({
    model,
    messages: [{ role: "user", content: "hi" }],
  })) {
    events.push(event);
  }
  return events;
}

test("streams text, tool calls, usage, and finish", async () => {
  const server = await startMockServer((_request, response) => {
    sse(response, [
      JSON.stringify({ choices: [{ delta: { role: "assistant" } }] }),
      JSON.stringify({ choices: [{ delta: { content: "Hello" } }] }),
      JSON.stringify({ choices: [{ delta: { content: " world" } }] }),
      JSON.stringify({
        choices: [
          {
            delta: {
              tool_calls: [
                { index: 0, id: "call_1", function: { name: "read_file", arguments: '{"pa' } },
              ],
            },
          },
        ],
      }),
      JSON.stringify({
        choices: [
          { delta: { tool_calls: [{ index: 0, function: { arguments: 'th":"a.txt"}' } }] } },
        ],
      }),
      JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] }),
      JSON.stringify({
        choices: [],
        usage: { prompt_tokens: 5, completion_tokens: 7, total_tokens: 12 },
      }),
    ]);
  });

  try {
    const provider = new OpenAIProvider({
      baseUrl: server.url,
      apiKey: "secret",
      fetchImpl: fetch,
    });
    const events = await collect(provider);

    assert.deepEqual(
      events.filter((event) => event.type === "text_delta"),
      [
        { type: "text_delta", text: "Hello" },
        { type: "text_delta", text: " world" },
      ],
    );
    const toolDeltas = events.filter((event) => event.type === "tool_call_delta");
    assert.equal(toolDeltas.length, 2);
    assert.deepEqual(toolDeltas[0], {
      type: "tool_call_delta",
      index: 0,
      id: "call_1",
      name: "read_file",
      argumentsDelta: '{"pa',
    });
    assert.deepEqual(events.find((event) => event.type === "usage"), {
      type: "usage",
      usage: { promptTokens: 5, completionTokens: 7, totalTokens: 12 },
    });
    assert.deepEqual(events.at(-1), { type: "finish", reason: "tool_calls" });

    const request = server.requests[0]!;
    assert.equal(request.body.model, "test-model");
    assert.equal(request.body.stream, true);
    assert.deepEqual(request.body.stream_options, { include_usage: true });
    assert.equal(request.headers.authorization, "Bearer secret");
    assert.equal(request.headers.accept, "text/event-stream");
  } finally {
    await server.close();
  }
});

test("surfaces HTTP errors as error events", async () => {
  const server = await startMockServer((_request, response) => {
    response.writeHead(401, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: { message: "bad key" } }));
  });

  try {
    const provider = new OpenAIProvider({ baseUrl: server.url, apiKey: "nope" });
    const events = await collect(provider);
    assert.equal(events.length, 1);
    const [event] = events;
    assert.equal(event?.type, "error");
    if (event?.type !== "error") return;
    assert.ok(event.error instanceof ProviderHttpError);
    assert.equal((event.error as ProviderHttpError).status, 401);
    assert.match(event.error.message, /bad key/);
    assert.equal(server.requests.length, 1);
  } finally {
    await server.close();
  }
});

test("retries without stream_options when the server rejects it", async () => {
  const server = await startMockServer((_request, response, index) => {
    if (index === 0) {
      response.writeHead(400, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { message: "unknown field stream_options" } }));
      return;
    }
    sse(response, [JSON.stringify({ choices: [{ delta: { content: "ok" } }] })]);
  });

  try {
    const provider = new OpenAIProvider({ baseUrl: server.url });
    const events = await collect(provider);
    assert.deepEqual(
      events.filter((event) => event.type === "text_delta"),
      [{ type: "text_delta", text: "ok" }],
    );
    assert.equal(server.requests.length, 2);
    assert.equal(server.requests[0]?.body.stream_options !== undefined, true);
    assert.equal(server.requests[1]?.body.stream_options, undefined);
  } finally {
    await server.close();
  }
});

test("reports an error when the response has no body", async () => {
  const server = await startMockServer((_request, response) => {
    response.writeHead(204);
    response.end();
  });

  try {
    const provider = new OpenAIProvider({ baseUrl: server.url });
    const events = await collect(provider);
    assert.equal(events[0]?.type, "error");
    if (events[0]?.type === "error") assert.match(events[0].error.message, /No response body/);
  } finally {
    await server.close();
  }
});

test("adds the OpenCode Go session header only for the Go endpoint", () => {
  assert.deepEqual(openCodeSessionHeaders("https://opencode.ai/inference/go/v1", "session-1"), {
    "x-opencode-session": "session-1",
  });
  assert.equal(openCodeSessionHeaders("https://opencode.ai/zen/v1", "session-1"), undefined);
  assert.equal(openCodeSessionHeaders("https://api.openai.com/v1", "session-1"), undefined);
  assert.equal(openCodeSessionHeaders("not a url", "session-1"), undefined);
});

test("retries transient 429 responses and honors Retry-After", async () => {
  const server = await startMockServer((_request, response, index) => {
    if (index === 0) {
      response.writeHead(429, { "retry-after": "0", "content-type": "application/json" });
      response.end(JSON.stringify({ error: { message: "slow down" } }));
      return;
    }
    sse(response, [JSON.stringify({ choices: [{ delta: { content: "recovered" } }] })]);
  });
  const sleeps: number[] = [];

  try {
    const provider = new OpenAIProvider({
      baseUrl: server.url,
      maxRetries: 2,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    const events = await collect(provider);
    assert.deepEqual(
      events.filter((event) => event.type === "text_delta"),
      [{ type: "text_delta", text: "recovered" }],
    );
    assert.equal(server.requests.length, 2);
    assert.deepEqual(sleeps, [0]);
  } finally {
    await server.close();
  }
});

test("gives up after maxRetries for repeated 5xx responses", async () => {
  const server = await startMockServer((_request, response) => {
    response.writeHead(503, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: { message: "unavailable" } }));
  });
  const sleeps: number[] = [];

  try {
    const provider = new OpenAIProvider({
      baseUrl: server.url,
      maxRetries: 2,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    const events = await collect(provider);
    const error = events.find((event) => event.type === "error");
    assert.ok(error && error.type === "error");
    if (!error || error.type !== "error") return;
    assert.ok(error.error instanceof ProviderHttpError);
    assert.equal((error.error as ProviderHttpError).status, 503);
    assert.equal(server.requests.length, 3);
    assert.deepEqual(sleeps, [500, 1000]);
  } finally {
    await server.close();
  }
});

test("retries a network failure before any stream output", async () => {
  let calls = 0;
  const provider = new OpenAIProvider({
    baseUrl: "http://example.test/v1",
    maxRetries: 1,
    sleep: async () => {},
    fetchImpl: async () => {
      calls += 1;
      if (calls === 1) throw new TypeError("fetch failed");
      return new Response(
        'data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n',
        { status: 200, headers: { "content-type": "text/event-stream" } },
      );
    },
  });
  const events = await collect(provider);
  assert.deepEqual(
    events.filter((event) => event.type === "text_delta"),
    [{ type: "text_delta", text: "ok" }],
  );
  assert.equal(calls, 2);
});

test("sends image attachments as OpenAI content parts", async () => {
  const server = await startMockServer((_request, response) => {
    sse(response, [JSON.stringify({ choices: [{ delta: { content: "seen" } }] })]);
  });
  try {
    const provider = new OpenAIProvider({ baseUrl: server.url });
    const events: StreamEvent[] = [];
    for await (const event of provider.stream({
      model: "vision-model",
      messages: [
        { role: "system", content: "be brief" },
        {
          role: "user",
          content: "what is this?",
          images: [
            { url: "data:image/png;base64,AAAA" },
            { url: "https://example.test/cat.jpg", detail: "low" },
          ],
        },
      ],
    })) {
      events.push(event);
    }
    const messages = server.requests[0]!.body.messages as Array<Record<string, unknown>>;
    assert.deepEqual(messages[0], { role: "system", content: "be brief" });
    assert.deepEqual(messages[1], {
      role: "user",
      content: [
        { type: "text", text: "what is this?" },
        { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } },
        { type: "image_url", image_url: { url: "https://example.test/cat.jpg", detail: "low" } },
      ],
    });
    assert.ok(events.some((event) => event.type === "text_delta"));
  } finally {
    await server.close();
  }
});
