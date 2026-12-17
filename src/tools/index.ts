import { ToolRegistry } from "./registry.js";
import { editFileTool, listDirTool, readFileTool, writeFileTool } from "./fs.js";
import { globTool, grepTool } from "./search.js";
import { runCommandTool } from "./shell.js";
import { todoWriteTool } from "./todo.js";
import { subagentTool } from "./subagent.js";
import { writeXlsxTool } from "./office.js";
import { writeDocxTool } from "./docx.js";
import { workspaceSearchTool } from "./workspace-search.js";
import { memoryForgetTool, memorySaveTool, memorySearchTool } from "./memory.js";
import { writePptxTool } from "./pptx.js";
import { readToolOutputTool } from "./artifact.js";
import { createUseSkillTool, type Skill } from "../skills.js";
import { fetchUrlTool, webSearchTool } from "./web.js";
import { gitChangeTool, gitInfoTool } from "./git.js";
import { lspTool } from "./lsp.js";

export function createDefaultRegistry(skills: Skill[] = []): ToolRegistry {
  const tools = [
    readFileTool,
    writeFileTool,
    editFileTool,
    listDirTool,
    globTool,
    grepTool,
    runCommandTool,
    todoWriteTool,
    subagentTool,
    writeXlsxTool,
    writeDocxTool,
    workspaceSearchTool,
    writePptxTool,
    memorySaveTool,
    memorySearchTool,
    memoryForgetTool,
    readToolOutputTool,
    fetchUrlTool,
    webSearchTool,
    gitInfoTool,
    gitChangeTool,
    lspTool,
  ];
  if (skills.length > 0) tools.push(createUseSkillTool(skills));
  return new ToolRegistry(tools);
}

export { ToolRegistry } from "./registry.js";
export { loadToolPlugin, registerToolPlugins } from "./plugin.js";
export { ToolError, type TodoItem, type Tool, type ToolContext } from "./types.js";
