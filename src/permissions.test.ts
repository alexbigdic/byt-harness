import assert from "node:assert/strict";
import { test } from "node:test";
import { PermissionGate, type PermissionRequest } from "./permissions.js";

function request(overrides: Partial<PermissionRequest> = {}): PermissionRequest {
  return {
    tool: "write_file",
    readOnly: false,
    key: "write_file:src/a.ts",
    input: {},
    summary: "{}",
    ...overrides,
  };
}

test("read-only tools are always allowed", async () => {
  const gate = new PermissionGate({ mode: "read-only" });
  const decision = await gate.check(request({ tool: "read_file", readOnly: true }));
  assert.equal(decision.allowed, true);
});

test("read-only mode denies modifying tools", async () => {
  const gate = new PermissionGate({ mode: "read-only" });
  const decision = await gate.check(request());
  assert.equal(decision.allowed, false);
  assert.equal(decision.source, "mode");
});

test("ask mode denies without an approver", async () => {
  const gate = new PermissionGate({ mode: "ask" });
  const decision = await gate.check(request());
  assert.equal(decision.allowed, false);
  assert.equal(decision.source, "non-interactive");
});

test("ask mode uses the approver and remembers always", async () => {
  const seen: PermissionRequest[] = [];
  let answer: "allow" | "always" | "deny" = "always";
  const gate = new PermissionGate({
    mode: "ask",
    approver: async (req) => {
      seen.push(req);
      return answer;
    },
  });

  const first = await gate.check(request());
  assert.equal(first.allowed, true);
  assert.equal(seen.length, 1);

  answer = "deny";
  const second = await gate.check(request());
  assert.equal(second.allowed, true, "always approval is remembered");
  assert.equal(seen.length, 1);

  const other = await gate.check(request({ key: "write_file:src/b.ts" }));
  assert.equal(other.allowed, false);
  assert.equal(seen.length, 2);
});

test("allowlist matches exact keys and wildcards", async () => {
  const gate = new PermissionGate({
    mode: "allowlist",
    allowPatterns: ["run_command:pnpm *", "write_file:src/exact.ts"],
  });
  assert.equal((await gate.check(request({ key: "run_command:pnpm test" }))).allowed, true);
  assert.equal((await gate.check(request({ key: "write_file:src/exact.ts" }))).allowed, true);
  assert.equal((await gate.check(request({ key: "write_file:src/other.ts" }))).allowed, false);
});

test("allowlist can match the tool name", async () => {
  const gate = new PermissionGate({ mode: "allowlist", allowPatterns: ["run_command"] });
  const decision = await gate.check(request({ tool: "run_command", key: "run_command:ls" }));
  assert.equal(decision.allowed, true);
});

test("yolo allows every tool", async () => {
  const gate = new PermissionGate({ mode: "yolo" });
  const decision = await gate.check(request({ readOnly: false }));
  assert.equal(decision.allowed, true);
});

test("plan mode allows reads but blocks writes and commands", async () => {
  const gate = new PermissionGate({ mode: "plan" });
  const read = await gate.check(request({ tool: "read_file", readOnly: true }));
  assert.equal(read.allowed, true);
  const write = await gate.check(request());
  assert.equal(write.allowed, false);
  assert.equal(write.source, "mode");
  assert.match(write.reason, /plan mode/);
  const command = await gate.check(request({ tool: "run_command", key: "run_command:ls" }));
  assert.equal(command.allowed, false);
});
