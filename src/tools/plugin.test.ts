import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createTempWorkspace } from "../test-helpers.js";
import { Workspace } from "../workspace.js";
import { ToolRegistry } from "./registry.js";
import { loadToolPlugin, registerToolPlugins } from "./plugin.js";

test("loads a local plugin factory and registers its tools", async () => {
  const dir = await mkdtemp(join(tmpdir(), "byt-plugin-"));
  const temp = await createTempWorkspace();
  try {
    const plugin = join(dir, "echo-plugin.mjs");
    await writeFile(
      plugin,
      `export function createTools({ z, defineTool }) {
        return [defineTool({
          name: "plugin_echo",
          description: "Echo text from a plugin",
          readOnly: true,
          parameters: z.object({ text: z.string() }),
          async execute({ text }) { return "plugin:" + text; },
        })];
      }`,
    );
    const tools = await loadToolPlugin(plugin);
    assert.equal(tools.length, 1);
    assert.equal(tools[0]?.name, "plugin_echo");
    const registry = new ToolRegistry();
    await registerToolPlugins(registry, [plugin]);
    const ctx = { workspace: new Workspace(temp.root), signal: new AbortController().signal, todos: { items: [] } };
    assert.equal(await registry.execute("plugin_echo", { text: "hi" }, ctx), "plugin:hi");
  } finally {
    await rm(dir, { recursive: true, force: true });
    await temp.cleanup();
  }
});
