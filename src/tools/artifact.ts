import { readFile, realpath } from "node:fs/promises";
import { basename, join, sep } from "node:path";
import { z } from "zod";
import { defineTool, ToolError } from "./types.js";

const MAX_CHARS = 40_000;

export const readToolOutputTool = defineTool({
  name: "read_tool_output",
  description:
    "Read the full text of a tool result that was too large for the conversation. " +
    "Use the artifact name shown in the truncated tool result; optionally page by line offset/limit.",
  readOnly: true,
  parameters: z.object({
    name: z.string().min(1).max(200).describe("Artifact name from the truncated tool result"),
    offset: z.number().int().min(0).optional().describe("Zero-based line offset"),
    limit: z.number().int().min(1).max(2000).optional().describe("Maximum lines to return"),
  }),
  async execute(input, ctx) {
    if (!ctx.artifactDir) {
      throw new ToolError("No artifact directory is configured for this run");
    }
    if (basename(input.name) !== input.name || input.name.startsWith(".")) {
      throw new ToolError("Invalid artifact name");
    }
    let root: string;
    let target: string;
    try {
      root = await realpath(ctx.artifactDir);
      target = await realpath(join(root, input.name));
    } catch {
      throw new ToolError(`Artifact not found: ${input.name}`);
    }
    if (target !== root && !target.startsWith(`${root}${sep}`)) {
      throw new ToolError("Artifact path escapes the artifact directory");
    }
    const text = await readFile(target, "utf8");
    const lines = text.split("\n");
    const offset = input.offset ?? 0;
    const limit = input.limit ?? 400;
    const selected = lines.slice(offset, offset + limit);
    const header = `[${input.name}: lines ${offset + 1}-${Math.min(lines.length, offset + limit)} of ${lines.length}]`;
    const body = selected.join("\n");
    return body.length <= MAX_CHARS
      ? `${header}\n${body}`
      : `${header}\n${body.slice(0, MAX_CHARS)}\n[… output truncated; narrow the line range …]`;
  },
});
