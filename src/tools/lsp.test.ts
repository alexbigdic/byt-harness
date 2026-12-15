import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { createTempWorkspace } from "../test-helpers.js";
import { Workspace } from "../workspace.js";
import { lspTool } from "./lsp.js";
import type { ToolContext } from "./types.js";

function hasClangd(): boolean {
  return spawnSync("clangd", ["--version"], { stdio: "ignore" }).status === 0;
}

async function cppContext(root: string): Promise<ToolContext> {
  return {
    workspace: new Workspace(root),
    signal: new AbortController().signal,
    todos: { items: [] },
    lspServers: { cpp: { command: "clangd", args: ["--background-index=false", "--log=error"] } },
  };
}

const SOURCE = `int add(int a, int b) { return a + b; }

int main() {
  int total = add(1, 2);
  return total;
}
`;

test(
  "lsp returns definitions, hover text and diagnostics from clangd",
  { skip: !hasClangd() },
  async () => {
    const temp = await createTempWorkspace();
    try {
      await writeFile(join(temp.root, "main.cpp"), SOURCE);
      const ctx = await cppContext(temp.root);

      const definition = await lspTool.execute(
        { operation: "definition", path: "main.cpp", line: 4, column: 15 },
        ctx,
      );
      assert.match(definition, /main\.cpp:1:5/);

      const hover = await lspTool.execute(
        { operation: "hover", path: "main.cpp", line: 4, column: 15 },
        ctx,
      );
      assert.match(hover, /add/);
      assert.match(hover, /int/);

      const diagnostics = await lspTool.execute(
        { operation: "diagnostics", path: "main.cpp", timeout_ms: 5000 },
        ctx,
      );
      assert.match(diagnostics, /No diagnostics|main\.cpp:/);
    } finally {
      await temp.cleanup();
    }
  },
);

test("lsp reports a missing server and validates positions", async () => {
  const temp = await createTempWorkspace();
  try {
    await writeFile(join(temp.root, "main.cpp"), SOURCE);
    const ctx: ToolContext = {
      workspace: new Workspace(temp.root),
      signal: new AbortController().signal,
      todos: { items: [] },
    };
    await assert.rejects(
      () => lspTool.execute({ operation: "definition", path: "main.cpp", line: 1, column: 1 }, ctx),
      /No language server configured for \.cpp/,
    );
    const serverCtx = await cppContext(temp.root);
    await assert.rejects(
      () => lspTool.execute({ operation: "definition", path: "main.cpp", line: 4 }, serverCtx),
      /requires line and column/,
    );
    await assert.rejects(
      () =>
        lspTool.execute(
          { operation: "definition", path: "main.cpp", line: 999, column: 1 },
          serverCtx,
        ),
      /out of range/,
    );
  } finally {
    await temp.cleanup();
  }
});
