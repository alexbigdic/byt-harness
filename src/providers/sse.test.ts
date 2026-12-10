import assert from "node:assert/strict";
import { test } from "node:test";
import { parseSse } from "./sse.js";

function streamOf(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

async function collect(stream: ReadableStream<Uint8Array>): Promise<string[]> {
  const out: string[] = [];
  for await (const data of parseSse(stream)) out.push(data);
  return out;
}

test("parses events split across chunks", async () => {
  const data = await collect(streamOf(["data: a\n", "\ndata: b\r", "\n\r\ndata: c\n\n"]));
  assert.deepEqual(data, ["a", "b", "c"]);
});

test("joins multiple data lines and ignores comments", async () => {
  const data = await collect(streamOf([": keepalive\n\ndata: one\ndata: two\n\n"]));
  assert.deepEqual(data, ["one\ntwo"]);
});

test("parses a final event without a trailing blank line", async () => {
  const data = await collect(streamOf(["data: tail"]));
  assert.deepEqual(data, ["tail"]);
});
