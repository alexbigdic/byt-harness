import { ToolRegistry } from "./registry.js";
import { editFileTool, listDirTool, readFileTool, writeFileTool } from "./fs.js";
import { globTool, grepTool } from "./search.js";
import { runCommandTool } from "./shell.js";
import { todoWriteTool } from "./todo.js";
import { subagentTool } from "./subagent.js";
import { writeXlsxTool } from "./office.js";

export function createDefaultRegistry(): ToolRegistry {
  return new ToolRegistry([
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
  ]);
}

export { ToolRegistry } from "./registry.js";
export { loadToolPlugin, registerToolPlugins } from "./plugin.js";
export { ToolError, type TodoItem, type Tool, type ToolContext } from "./types.js";
