import { z } from "zod";
import { defineTool, ToolError, type SubagentResult, type SubagentRole } from "./types.js";

const taskSchema = z.object({
  prompt: z.string().min(1).describe("Self-contained instructions for the child agent."),
  max_turns: z.number().int().positive().max(20).optional().describe("Optional turn limit."),
});

const agentSchema = z.object({
  role: z
    .enum(["researcher", "implementer", "reviewer"])
    .optional()
    .describe("Optional role: researcher, implementer or reviewer."),
  prompt: z.string().min(1).describe("Self-contained instructions for this stage."),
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
    agents: z
      .array(agentSchema)
      .min(2)
      .max(4)
      .optional()
      .describe("Role-aware orchestration: 2-4 agents, in parallel or as a pipeline."),
    strategy: z
      .enum(["parallel", "pipeline"])
      .optional()
      .describe("How `agents` run: parallel (default) or pipeline (each stage sees the previous output)."),
  })
  .refine(
    (value) =>
      [value.prompt, value.tasks, value.agents].filter((item) => item !== undefined).length === 1,
    { message: "provide exactly one of prompt, tasks, or agents" },
  )
  .refine((value) => value.strategy === undefined || value.agents !== undefined, {
    message: "strategy requires agents",
  });

export const subagentTool = defineTool({
  name: "subagent",
  description:
    "Delegate focused work to child agents. Use `prompt` for one subtask, `tasks` (2-4) " +
    "to run independent subtasks in parallel, or `agents` (2-4) with optional roles " +
    "(researcher/implementer/reviewer) and `strategy: pipeline` to hand each stage's output " +
    "to the next. Children share the workspace and tools but have no conversation history.",
  readOnly: false,
  parameters: schema,
  permissionKey(input) {
    if (input.agents) {
      return `subagent:${input.strategy ?? "parallel"}:${input.agents.map((agent) => agent.role ?? "agent").join(">")}`;
    }
    if (input.tasks) {
      return `subagent:parallel:${input.tasks.map((task) => task.prompt.split("\n")[0]).join(" | ")}`;
    }
    return `subagent:${input.prompt ?? ""}`;
  },
  async execute(input, ctx) {
    if (!ctx.runSubagent) {
      throw new ToolError("Subagent support is not configured");
    }
    if (input.agents) {
      const agents: Array<{ role?: SubagentRole; prompt: string }> = input.agents;
      if (input.strategy === "pipeline") {
        const stages: string[] = [];
        let previous = "";
        for (const [index, stage] of agents.entries()) {
          const prompt =
            previous === ""
              ? stage.prompt
              : `${stage.prompt}\n\nPrevious stage output:\n${previous.slice(0, 8000)}`;
          try {
            const result = await ctx.runSubagent!({
              prompt,
              maxTurns: input.max_turns,
              ...(stage.role ? { role: stage.role } : {}),
            });
            previous = result.text;
            stages.push(`## Stage ${index + 1} (${stage.role ?? "agent"})\n${formatResult(result)}`);
          } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            return `${stages.join("\n\n")}\n\n## Stage ${index + 1} (${stage.role ?? "agent"}) failed: ${reason}`;
          }
        }
        return `${stages.join("\n\n")}\n\nFinal output:\n${previous}`;
      }
      const results = await Promise.allSettled(
        agents.map((agent) =>
          ctx.runSubagent!({
            prompt: agent.prompt,
            maxTurns: input.max_turns,
            ...(agent.role ? { role: agent.role } : {}),
          }),
        ),
      );
      const sections = results.map((result: PromiseSettledResult<SubagentResult>, index: number) => {
        const agent = agents[index]!;
        const label = `## ${agent.role ?? `Agent ${index + 1}`}: ${agent.prompt.split("\n")[0]}`;
        return result.status === "fulfilled"
          ? `${label}\n${formatResult(result.value)}`
          : `${label}\nFailed: ${result.reason instanceof Error ? result.reason.message : String(result.reason)}`;
      });
      const failed = results.filter((result) => result.status === "rejected").length;
      return `${sections.join("\n\n")}\n\n(${results.length - failed}/${results.length} agents succeeded)`;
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
