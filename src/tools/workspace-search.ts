import { z } from "zod";
import { DocumentIndex } from "../index/document-index.js";
import { defineTool } from "./types.js";
import type { Workspace } from "../workspace.js";

const indexes = new WeakMap<Workspace, DocumentIndex>();

/** Reuse one index per workspace instance (one run), so repeated searches are cheap. */
export function indexForWorkspace(workspace: Workspace): DocumentIndex {
  let index = indexes.get(workspace);
  if (!index) {
    index = new DocumentIndex({ root: workspace.root });
    indexes.set(workspace, index);
  }
  return index;
}

const schema = z.object({
  query: z.string().min(1).describe("What to look for (natural language or keywords)"),
  path: z.string().optional().describe("Only search this directory, relative to the workspace root"),
  limit: z.number().int().min(1).max(20).optional().describe("Maximum chunks (default 8)"),
});

export const workspaceSearchTool = defineTool({
  name: "workspace_search",
  description:
    "Rank files in the workspace by relevance to a query and return the best matching " +
    "line ranges with snippets, headings and scores. Uses lexical BM25 over chunked text, " +
    "paths and Markdown headings; use grep for exact regular expressions and glob for file names.",
  readOnly: true,
  parameters: schema,
  async execute(input, ctx) {
    if (input.path !== undefined) ctx.workspace.resolve(input.path); // workspace jail
    const index = ctx.documentIndex ?? indexForWorkspace(ctx.workspace);
    const hits = await index.search(input.query, {
      limit: input.limit ?? 8,
      ...(input.path === undefined ? {} : { path: input.path }),
    });
    if (hits.length === 0) return `No matches for "${input.query}".`;
    const blocks = hits.map((hit) => {
      const snippet = hit.text.split("\n").slice(0, 4).join("\n").slice(0, 320);
      const header = `${hit.path}:${hit.startLine}-${hit.endLine}${hit.heading ? ` (${hit.heading})` : ""} score=${hit.score}`;
      return `${header}\n${snippet
        .split("\n")
        .map((line) => `  ${line}`)
        .join("\n")}`;
    });
    return `# ${hits.length} match(es) for "${input.query}"\n\n${blocks.join("\n\n")}`;
  },
});
