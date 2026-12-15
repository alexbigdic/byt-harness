import assert from "node:assert/strict";
import { test } from "node:test";
import { parseLspServers, resolveLspServer } from "./servers.js";

test("parses extension to command mappings", () => {
  const servers = parseLspServers([
    "cpp=clangd --background-index=false",
    ".rs=rust-analyzer",
  ]);
  assert.deepEqual(servers.cpp, { command: "clangd", args: ["--background-index=false"] });
  assert.deepEqual(servers.rs, { command: "rust-analyzer", args: [] });
  assert.deepEqual(resolveLspServer(servers, "src/main.cpp"), servers.cpp);
  assert.deepEqual(resolveLspServer(servers, "src/lib.rs"), servers.rs);
  assert.equal(resolveLspServer(servers, "src/app.py"), undefined);
  assert.equal(resolveLspServer(undefined, "src/main.cpp"), undefined);
});

test("rejects malformed values", () => {
  assert.throws(() => parseLspServers(["clangd"]), /expected <extension>=<command>/);
  assert.throws(() => parseLspServers(["=clangd"]), /expected <extension>=<command>/);
  assert.throws(() => parseLspServers(["cpp="]), /expected <extension>=<command>/);
});
