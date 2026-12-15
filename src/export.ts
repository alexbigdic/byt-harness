import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { ChatMessage } from "./providers/types.js";
import { SessionNotFoundError, SessionStore, type SessionMeta } from "./session/store.js";

export interface ExportOptions {
  store: SessionStore;
  id: string;
  /** Include tool calls and tool results. Default true. */
  includeTools?: boolean;
  /** Include the system prompt. Default false. */
  includeSystem?: boolean;
  /** Overwrite the output file if it exists. Default false. */
  overwrite?: boolean;
}

export interface ExportResult {
  path: string;
  bytes: number;
  messages: number;
  title: string;
}

/** Render a loaded session as readable Markdown. */
export function renderSessionMarkdown(
  meta: SessionMeta,
  messages: ChatMessage[],
  options: { includeTools?: boolean; includeSystem?: boolean } = {},
): string {
  const includeTools = options.includeTools ?? true;
  const includeSystem = options.includeSystem ?? false;
  const lines: string[] = [
    `# ${meta.title || "Session"}`,
    "",
    `- Session: \`${meta.id}\``,
    `- Model: \`${meta.model}\``,
    `- Started: ${meta.createdAt}`,
    `- Updated: ${meta.updatedAt}`,
    `- Workspace: \`${meta.workspace}\``,
    "",
    "---",
    "",
  ];

  for (const message of messages) {
    if (message.role === "system") {
      if (!includeSystem) continue;
      lines.push("## System", "", fence(message.content ?? ""), "");
      continue;
    }
    if (message.role === "user") {
      const images = message.images?.length
        ? `\n\n[${message.images.length} image(s) attached]`
        : "";
      lines.push("## You", "", `${message.content ?? ""}${images}`, "");
      continue;
    }
    if (message.role === "assistant") {
      const toolCalls = includeTools ? (message.tool_calls ?? []) : [];
      if (message.content) {
        lines.push("## byt", "", message.content, "");
      }
      for (const call of toolCalls) {
        lines.push(`> Tool call: \`${call.function.name}\``, "", fence(prettyArgs(call.function.arguments)), "");
      }
      continue;
    }
    if (message.role === "tool") {
      if (!includeTools) continue;
      const name = message.name ?? "tool";
      lines.push(`### Tool result: \`${name}\``, "", fence(message.content ?? ""), "");
    }
  }

  return `${lines.join("\n").trimEnd()}\n`;
}

function fence(text: string): string {
  const body = text.trimEnd();
  const longestTicks = Math.max(0, ...[...body.matchAll(/`+/g)].map((m) => m[0].length));
  const ticks = "`".repeat(Math.max(3, longestTicks + 1));
  return `${ticks}\n${body}\n${ticks}`;
}

function prettyArgs(raw: string): string {
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

/** Write a session transcript to a Markdown file. */
export async function exportSessionMarkdown(
  options: ExportOptions,
  destination: string,
): Promise<ExportResult> {
  const meta = await options.store.resolve(options.id);
  const loaded = await options.store.load(meta.id);
  const markdown = renderSessionMarkdown(loaded.meta, loaded.messages, {
    includeTools: options.includeTools,
    includeSystem: options.includeSystem,
  });
  const path = resolve(destination);
  if (!options.overwrite) {
    const { open } = await import("node:fs/promises");
    let handle;
    try {
      handle = await open(path, "wx");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") {
        throw new Error(`output file already exists: ${path} (use --force to overwrite)`);
      }
      throw error;
    }
    await handle.writeFile(markdown, "utf8");
    await handle.close();
  } else {
    await writeFile(path, markdown, "utf8");
  }
  return {
    path,
    bytes: Buffer.byteLength(markdown),
    messages: loaded.messages.length,
    title: loaded.meta.title,
  };
}

export { SessionNotFoundError };
