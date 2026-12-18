import assert from "node:assert/strict";
import type { ServerResponse } from "node:http";
import { test } from "node:test";
import { ApprovalBroker } from "./approvals.js";

function fakeResponse(events: string[]): ServerResponse {
  return {
    writableEnded: false,
    write(chunk: string) {
      events.push(chunk);
      return true;
    },
  } as unknown as ServerResponse;
}

test("denies requests that have no active run", async () => {
  const broker = new ApprovalBroker();
  assert.equal(
    await broker.request({ tool: "write_file", readOnly: false, key: "write_file:a", input: {}, summary: "a" }),
    "deny",
  );
});

test("emits an SSE prompt and resolves with the client decision", async () => {
  const broker = new ApprovalBroker();
  const events: string[] = [];
  const response = fakeResponse(events);
  const outcome = broker.run(response, () =>
    broker.request({ tool: "write_file", readOnly: false, key: "write_file:a", input: {}, summary: "a" }),
  );
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(events.join(""), /event: approval/);
  const id = /"id":"([^"]+)"/.exec(events.join(""))![1]!;
  assert.equal(broker.size, 1);
  assert.equal(broker.resolve(id, "always"), true);
  assert.equal(await outcome, "always");
  assert.equal(broker.resolve(id, "deny"), false);
  assert.equal(broker.size, 0);
});

test("denies pending requests when the response closes or times out", async () => {
  const broker = new ApprovalBroker({ timeoutMs: 20 });
  const events: string[] = [];
  const response = fakeResponse(events);
  const pending = broker.run(response, () =>
    broker.request({ tool: "run_command", readOnly: false, key: "run_command:ls", input: {}, summary: "ls" }),
  );
  await new Promise((resolve) => setImmediate(resolve));
  broker.denyFor(response);
  assert.equal(await pending, "deny");

  const timedOut = broker.run(response, () =>
    broker.request({ tool: "run_command", readOnly: false, key: "run_command:ls", input: {}, summary: "ls" }),
  );
  assert.equal(await timedOut, "deny");
});
