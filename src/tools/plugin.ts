import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { defineTool, ToolError, type Tool } from "./types.js";
import type { ToolRegistry } from "./registry.js";

/** Stable helpers handed to locally trusted tool plugins. */
export interface ToolPluginApi {
  z: typeof z;
  defineTool: typeof defineTool;
  ToolError: typeof ToolError;
}

export type ToolPluginFactory = (api: ToolPluginApi) => Tool[] | Promise<Tool[]>;

const PLUGIN_API: ToolPluginApi = { z, defineTool, ToolError };

/**
 * Loads a plugin module. A plugin must export `createTools(api)` (preferred)
 * or a default function with the same signature.
 */
export async function loadToolPlugin(path: string): Promise<Tool[]> {
  const absolute = resolve(path);
  let module: unknown;
  try {
    module = await import(pathToFileURL(absolute).href);
  } catch (error) {
    throw new ToolError(`Cannot load plugin ${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
  const record = module as Record<string, unknown>;
  const factory = record.createTools ?? record.default;
  if (typeof factory !== "function") {
    throw new ToolError(`Plugin ${path} must export createTools(api) or a default function`);
  }
  const tools = await factory(PLUGIN_API);
  if (!Array.isArray(tools)) {
    throw new ToolError(`Plugin ${path} must return an array of tools`);
  }
  for (const tool of tools) {
    if (!isTool(tool)) throw new ToolError(`Plugin ${path} returned an invalid tool`);
  }
  return tools;
}

export async function registerToolPlugins(registry: ToolRegistry, paths: string[]): Promise<void> {
  for (const path of paths) {
    const tools = await loadToolPlugin(path);
    for (const tool of tools) registry.register(tool);
  }
}

function isTool(value: unknown): value is Tool {
  if (value === null || typeof value !== "object") return false;
  const tool = value as Record<string, unknown>;
  return (
    typeof tool.name === "string" &&
    typeof tool.description === "string" &&
    typeof tool.readOnly === "boolean" &&
    typeof tool.execute === "function" &&
    typeof tool.permissionKey === "function" &&
    tool.parameters !== undefined
  );
}
