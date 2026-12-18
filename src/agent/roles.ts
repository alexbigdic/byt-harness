import type { SubagentRole } from "../tools/types.js";

const ROLE_INSTRUCTIONS: Record<SubagentRole, string> = {
  researcher:
    "You are a research subagent. Gather facts from the workspace, cite files and line numbers, and do not modify files.",
  implementer:
    "You are an implementation subagent. Make the requested changes and verify them with the available tools.",
  reviewer:
    "You are a review subagent. Inspect the work critically, avoid modifying files unless asked, and report concrete issues.",
};

export function roleInstruction(role: SubagentRole | undefined): string | undefined {
  return role ? ROLE_INSTRUCTIONS[role] : undefined;
}
