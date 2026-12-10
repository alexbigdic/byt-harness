import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadMcpConfig, parseMcpSpec, resolveMcpServers } from "./config.js";

test("parseMcpSpec parses quoted commands", () => {
  const server = parseMcpSpec('fixture=node "server file.mjs" --flag');
  assert.equal(server.name, "fixture");
  assert.equal(server.command, "node");
  assert.deepEqual(server.args, ["server file.mjs", "--flag"]);
  assert.throws(() => parseMcpSpec("missing-equals"), /name=command/);
  assert.throws(() => parseMcpSpec('x=node "unterminated'), /unterminated/);
});

test("loadMcpConfig validates and normalizes servers", async () => {
  const dir = await mkdtemp(join(tmpdir(), "byt-mcp-config-"));
  try {
    const path = join(dir, "mcp.json");
    await writeFile(path, JSON.stringify({
      mcpServers: {
        files: { command: "npx", args: ["-y", "server"], env: { TOKEN: "x" }, cwd: "/tmp" },
      },
    }));
    const servers = loadMcpConfig(path);
    assert.deepEqual(servers, [{
      name: "files",
      command: "npx",
      args: ["-y", "server"],
      env: { TOKEN: "x" },
      cwd: "/tmp",
    }]);
    await writeFile(path, JSON.stringify({ mcpServers: { bad: { args: [] } } }));
    assert.throws(() => loadMcpConfig(path), /needs a non-empty command/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("resolveMcpServers rejects duplicate names", () => {
  assert.throws(
    () => resolveMcpServers(["a=node", "a=node"]),
    /duplicate MCP server name/,
  );
});
