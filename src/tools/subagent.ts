import { z } from "zod";
import { defineTool, ToolError } from "./types.js";

const taskSchema = z.object({
  prompt: z.string().min(1).describe("Self-contained instructions for the child agent."),
  max_turns: z.number().int().positive().max(20).optional().describe("Optional turn limit."),
});

const schema = z
  .object({
    prompt: z
      .string()
      .min(1)
      .optional()
      .describe("Clear, self-contained instructions for one child agent."),
    max_turns: z.number().int().positive().max(20).optional().describe("Turn limit (default 12)."),
    tasks: z
      .array(taskSchema)
      .min(2)
      .max(4)
      .optional()
      .describe("Run several independent child agents in parallel (2-4 tasks)."),
  })
  .refine((value) => (value.tasks ? value.prompt === undefined : value.prompt !== undefined), {
    message: "provide either prompt or tasks (2-4), not both",
  });

export const subagentTool = defineTool({
  name: "subagent",
  description:
    "Delegate focused work to child agents. Use `prompt` for one subtask, or `tasks` (2-4) " +
    "to run several independent subtasks in parallel and get labeled results. Children " +
    "share the workspace and tools but have no conversation history.",
  readOnly: false,
  parameters: schema,
  permissionKey(input) {
    if (input.tasks) {
      return `subagent:parallel:${input.tasks.map((task) => task.prompt.split("\n")[0]).join(" | ")}`;
    }
    return `subagent:${input.prompt ?? ""}`;
  },
  async execute(input, ctx) {
    if (!ctx.runSubagent) {
      throw new ToolError("Subagent support is not configured");
    }
    if (input.tasks) {
      const results = await Promise.allSettled(
        input.tasks.map((task) =>
          ctx.runSubagent!({ prompt: task.prompt, maxTurns: task.max_turns ?? input.max_turns }),
        ),
      );
      const sections = results.map((result, index) => {
        const label = `## Task ${index + 1}: ${input.tasks![index]!.prompt.split("\n")[0]}`;
        if (result.status === "fulfilled") {
          return `${label}\n${formatResult(result.value)}`;
        }
        const reason =
          result.reason instanceof Error ? result.reason.message : String(result.reason);
        return `${label}\nFailed: ${reason}`;
      });
      const failed = results.filter((result) => result.status === "rejected").length;
      return `${sections.join("\n\n")}\n\n(${results.length - failed}/${results.length} subagents succeeded)`;
    }
    const result = await ctx.runSubagent({ prompt: input.prompt!, maxTurns: input.max_turns });
    return formatResult(result);
  },
});

function formatResult(result: { text: string; turns: number; usage?: { promptTokens: number; completionTokens: number } }): string {
  const usage = result.usage
    ? ` (${result.usage.promptTokens} in / ${result.usage.completionTokens} out)`
    : "";
  return `Subagent finished in ${result.turns} turn${result.turns === 1 ? "" : "s"}${usage}:\n${result.text}`;
}
