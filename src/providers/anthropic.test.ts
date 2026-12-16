import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { AnthropicProvider, toAnthropicRequest } from "./anthropic.js";
import type { StreamEvent } from "./types.js";

async function startMockServer(
  handler: (request: IncomingMessage, response: ServerResponse, index: number) => void,
): Promise<{ url: string; requests: Array<Record<string, unknown>>; close: () => Promise<void> }> {
  const requests: Array<Record<string, unknown>> = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      requests.push(JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>);
      handler(request, response, requests.length - 1);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/v1`,
    requests,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}

function anthropicSse(response: ServerResponse, payloads: unknown[]): void {
  response.writeHead(200, { "content-type": "text/event-stream" });
  for (const payload of payloads) {
    const data = JSON.stringify(payload);
    response.write(`event: ${(payload as { type: string }).type}\ndata: ${data}\n\n`);
  }
  response.end();
}

async function collect(provider: AnthropicProvider): Promise<StreamEvent[]> {
  const events: StreamEvent[] = [];
  for await (const event of provider.stream({
    model: "claude-test",
    messages: [{ role: "user", content: "hi" }],
  })) {
    events.push(event);
  }
  return events;
}

test("converts messages, tools and images for the Anthropic API", () => {
  const body = toAnthropicRequest({
    model: "claude-test",
    messages: [
      { role: "system", content: "be nice" },
      { role: "user", content: "look", images: [{ url: "data:image/png;base64,AAAA" }] },
      {
        role: "assistant",
        content: null,
        tool_calls: [
          { id: "t1", type: "function", function: { name: "read_file", arguments: '{"path":"a.txt"}' } },
        ],
      },
      { role: "tool", tool_call_id: "t1", content: "file body" },
    ],
    tools: [
      {
        type: "function",
        function: {
          name: "read_file",
          description: "Read a file",
          parameters: { type: "object", properties: { path: { type: "string" } } },
        },
      },
    ],
    maxTokens: 123,
  });
  assert.equal(body.system, "be nice");
  assert.equal(body.max_tokens, 123);
  assert.equal(body.stream, true);
  const messages = body.messages as Array<{ role: string; content: Array<Record<string, unknown>> }>;
  assert.equal(messages.length, 3);
  assert.deepEqual(messages[0]!.content[0], {
    type: "image",
    source: { type: "base64", media_type: "image/png", data: "AAAA" },
  });
  assert.deepEqual(messages[1]!.content[0], {
    type: "tool_use",
    id: "t1",
    name: "read_file",
    input: { path: "a.txt" },
  });
  assert.deepEqual(messages[2]!.content[0], {
    type: "tool_result",
    tool_use_id: "t1",
    content: "file body",
  });
  const tools = body.tools as Array<Record<string, unknown>>;
  assert.equal(tools[0]!.name, "read_file");
  assert.deepEqual(tools[0]!.input_schema, {
    type: "object",
    properties: { path: { type: "string" } },
  });
});

test("streams Anthropic text, tool use and usage events", async () => {
  const server = await startMockServer((_request, response) => {
    anthropicSse(response, [
      { type: "message_start", message: { usage: { input_tokens: 11, output_tokens: 0 } } },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Looking" } },
      { type: "content_block_stop", index: 0 },
      {
        type: "content_block_start",
        index: 1,
        content_block: { type: "tool_use", id: "tool_1", name: "read_file" },
      },
      {
        type: "content_block_delta",
        index: 1,
        delta: { type: "input_json_delta", partial_json: '{"path":' },
      },
      {
        type: "content_block_delta",
        index: 1,
        delta: { type: "input_json_delta", partial_json: '"a.txt"}' },
      },
      { type: "content_block_stop", index: 1 },
      { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 9 } },
      { type: "message_stop" },
    ]);
  });
  try {
    const provider = new AnthropicProvider({ baseUrl: server.url, apiKey: "secret" });
    const events = await collect(provider);
    assert.deepEqual(
      events.filter((event) => event.type === "text_delta"),
      [{ type: "text_delta", text: "Looking" }],
    );
    const toolDeltas = events.filter((event) => event.type === "tool_call_delta");
    assert.deepEqual(toolDeltas[0], {
      type: "tool_call_delta",
      index: 0,
      id: "tool_1",
      name: "read_file",
    });
    assert.deepEqual(toolDeltas[1], { type: "tool_call_delta", index: 0, argumentsDelta: '{"path":' });
    assert.deepEqual(events.find((event) => event.type === "usage"), {
      type: "usage",
      usage: { promptTokens: 11, completionTokens: 9, totalTokens: 20 },
    });
    assert.deepEqual(events.at(-1), { type: "finish", reason: "tool_calls" });
    const request = server.requests[0] as {
      stream: boolean;
      max_tokens: number;
      messages: Array<{ role: string }>;
    };
    assert.equal(request.stream, true);
    assert.equal(request.max_tokens, 4096);
    assert.equal(request.messages[0]!.role, "user");
  } finally {
    await server.close();
  }
});

test("surfaces Anthropic HTTP errors", async () => {
  const server = await startMockServer((_request, response) => {
    response.writeHead(401, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: { message: "bad key" } }));
  });
  try {
    const provider = new AnthropicProvider({ baseUrl: server.url, apiKey: "nope" });
    const events = await collect(provider);
    assert.equal(events.length, 1);
    assert.equal(events[0]?.type, "error");
    if (events[0]?.type === "error") assert.match(events[0].error.message, /bad key/);
  } finally {
    await server.close();
  }
});
