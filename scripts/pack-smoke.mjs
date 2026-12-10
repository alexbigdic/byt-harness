#!/usr/bin/env node
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";

const root = resolve(import.meta.dirname, "..");
const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
const temp = await mkdtemp(join(tmpdir(), "byt-pack-smoke-"));

function exe(name, args, options) {
  return execFileSync(name, args, { encoding: "utf8", stdio: "pipe", ...options });
}

try {
  exe("pnpm", ["pack", "--pack-destination", temp], { cwd: root });
  const files = await readdir(temp);
  const tarball = files.find((file) => file.endsWith(".tgz"));
  assert.ok(tarball, `pnpm pack did not create a tarball: ${files.join(", ")}`);

  const app = join(temp, "app");
  await mkdir(app);
  await writeFile(join(app, "package.json"), JSON.stringify({ name: "pack-smoke", private: true, type: "module" }));
  exe("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund", join(temp, tarball)], { cwd: app });

  const bin = join(app, "node_modules", ".bin", "byt");
  const version = exe(bin, ["--version"], { cwd: app }).trim();
  assert.equal(version, pkg.version, `unexpected --version output: ${version}`);

  const imported = exe(process.execPath, [
    "--input-type=module",
    "-e",
    "import { Harness, createHarness } from 'byt-harness'; " +
      "if (typeof Harness !== 'function' || typeof createHarness !== 'function') process.exit(1); " +
      "console.log('exports-ok');",
  ], { cwd: app }).trim();
  assert.equal(imported, "exports-ok");

  const handshake = spawnSync(bin, ["mcp-serve", "--read-only", "-C", app], {
    cwd: app,
    encoding: "utf8",
    timeout: 15_000,
    input: [
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "pack-smoke", version: "1" } },
      }),
      JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
      "",
    ].join("\n"),
  });
  assert.equal(handshake.status, 0, handshake.stderr || "mcp-serve exited non-zero");
  const lines = handshake.stdout.split("\n").filter(Boolean).map((line) => JSON.parse(line));
  assert.ok(lines.some((line) => line.result?.serverInfo), "missing MCP initialize response");
  assert.ok(lines.some((line) => Array.isArray(line.result?.tools)), "missing MCP tools/list response");

  console.log(`pack smoke ok: byt-harness@${version}`);
} finally {
  await rm(temp, { recursive: true, force: true });
}
