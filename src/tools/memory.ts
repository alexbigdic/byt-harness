import { z } from "zod";
import { MemoryStore } from "../memory/store.js";
import { defineTool, type ToolContext } from "./types.js";

function storeFor(ctx: ToolContext): MemoryStore {
  return ctx.memory ?? new MemoryStore();
}

export const memorySaveTool = defineTool({
  name: "memory_save",
  description:
    "Save one durable fact, preference or decision to long-term memory. Keep it short and " +
    "self-contained; do not save temporary progress or secrets.",
  readOnly: false,
  parameters: z.object({
    text: z.string().min(1).max(4000).describe("The memory to keep"),
    tags: z.array(z.string()).max(10).optional().describe("Short lowercase labels"),
  }),
  permissionKey: () => "memory_save",
  async execute(input, ctx) {
    const record = await storeFor(ctx).add({
      text: input.text,
      tags: input.tags ?? [],
      workspace: ctx.workspace.root,
    });
    return `${record.merged ? "Updated" : "Saved"} ${record.id}${record.tags.length ? ` (tags: ${record.tags.join(", ")})` : ""}.`;
  },
});

export const memorySearchTool = defineTool({
  name: "memory_search",
  description:
    "Search long-term memory by keywords. Returns the best matching memories with ids, " +
    "tags and scores; use it before asking the user to repeat context.",
  readOnly: true,
  parameters: z.object({
    query: z.string().min(1).describe("Keywords or a short question"),
    limit: z.number().int().min(1).max(20).optional().describe("Maximum results (default 5)"),
  }),
  async execute(input, ctx) {
    const hits = await storeFor(ctx).search(input.query, {
      workspace: ctx.workspace.root,
      limit: input.limit ?? 5,
    });
    if (hits.length === 0) return `No memories matched "${input.query}".`;
    return hits
      .map(
        (hit) =>
          `[${hit.score.toFixed(2)}] ${hit.id}${hit.tags.length ? ` (${hit.tags.join(", ")})` : ""}\n${hit.text}`,
      )
      .join("\n\n");
  },
});

export const memoryForgetTool = defineTool({
  name: "memory_forget",
  description: "Delete one memory by its exact id. Use only for obsolete or wrong memories.",
  readOnly: false,
  parameters: z.object({
    id: z.string().min(1).describe("Exact memory id from memory_search"),
  }),
  permissionKey: (input) => `memory_forget:${input.id}`,
  async execute(input, ctx) {
    const removed = await storeFor(ctx).remove(input.id);
    return `Forgot ${removed.id}: ${removed.text.slice(0, 120)}`;
  },
});
