import { z } from "zod";
import { defineTool, ToolError } from "./types.js";

export const subagentTool = defineTool({
  name: "subagent",
  description:
    "Delegate a focused investigation or subtask to a child agent. Use it for independent research or a self-contained change; the child has the same workspace and tools but no conversation history.",
  readOnly: false,
  parameters: z.object({
    prompt: z.string().min(1).describe("Clear, self-contained instructions for the child agent."),
    max_turns: z.number().int().positive().max(20).optional().describe("Optional turn limit (default 12)."),
  }),
  permissionKey: (input) => `subagent:${input.prompt}`,
  async execute(input, ctx) {
    if (!ctx.runSubagent) {
      throw new ToolError("Subagent support is not configured");
    }
    const result = await ctx.runSubagent({ prompt: input.prompt, maxTurns: input.max_turns });
    const usage = result.usage
      ? ` (${result.usage.promptTokens} in / ${result.usage.completionTokens} out)`
      : "";
    return `Subagent finished in ${result.turns} turn${result.turns === 1 ? "" : "s"}${usage}:\n${result.text}`;
  },
});
