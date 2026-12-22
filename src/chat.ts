import { createInterface } from "node:readline";
import type { Harness } from "./harness.js";
import type { ChatMessage, ImageInput } from "./providers/types.js";
import type { Approval, PermissionRequest } from "./permissions.js";
import { CheckpointStore } from "./checkpoints.js";
import { expandCommand, matchCommand, type CustomCommand } from "./commands.js";
import { expandMentions } from "./mentions.js";
import { costOf, formatCost, type PricingTable } from "./pricing.js";
import { shortId, type SessionStore } from "./session/store.js";

export interface ChatApprovalState {
  controller: AbortController;
  /** Set by chat mode so approvals share the chat readline. */
  ask?: (request: PermissionRequest) => Promise<Approval>;
}

export interface ChatOptions {
  harness: Harness;
  images?: ImageInput[];
  sessionId?: string;
  history?: ChatMessage[];
  sessionStore?: SessionStore | null;
  approvalState: ChatApprovalState;
  /** Custom prompt commands discovered from .byt/commands. */
  commands?: CustomCommand[];
  /** Optional per-model prices (USD per 1M tokens) for cost display. */
  pricing?: PricingTable;
}

const HELP = `commands:
  /help       show this help
  /new        start a new session
  /session    show the current session
  /sessions   list recent sessions
  /resume <id> resume a session by id or short prefix
  /model [name] show or switch the model
  /undo       revert the last file-changing tool call
  /rename <title> rename the current session
  /fork [title]  branch the current session into a new one
  /delete     delete the current session (asks for confirmation)
  /exit       leave chat (also /quit)`;

/**
 * A small terminal client for the same Harness used by print mode and the
 * HTTP server. It intentionally keeps the interaction plain: one prompt,
 * one response, the same tools and approvals as a normal run.
 */
export async function chatMain(options: ChatOptions): Promise<number> {
  let images = options.images;
  const { harness } = options;
  let sessionId = options.sessionId;
  let history = options.history ?? [];
  const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: true });
  const previousAsk = options.approvalState.ask;
  options.approvalState.ask = (request) => askApprovalOnRl(rl, request);
  let running = false;
  let currentController: AbortController | undefined;
  rl.on("SIGINT", () => {
    if (running) currentController?.abort();
    else rl.close();
  });

  process.stderr.write(
    `byt chat · ${harness.model} · ${harness.workspace.root}\n` +
      `permission: ${harness.permissionMode}${sessionId ? ` · session ${sessionId}` : ""}\n` +
      `type /help for commands, /exit to leave\n\n`,
  );

  while (true) {
    const line = await askLine(rl, "byt> ");
    if (line === null) break;
    let input = line.trim();
    if (!input) continue;
    if (input === "/exit" || input === "/quit") break;
    if (input === "/help") {
      const custom = (options.commands ?? [])
        .map((command) => `  /${command.name}${command.description ? `  ${command.description}` : ""}`)
        .join("\n");
      process.stderr.write(`${HELP}${custom ? `\ncustom commands:\n${custom}` : ""}\n\n`);
      continue;
    }
    if (input === "/model" || input.startsWith("/model ")) {
      const next = input.slice("/model".length).trim();
      if (!next) {
        process.stderr.write(`model ${harness.model}\n\n`);
        continue;
      }
      try {
        harness.setModel(next);
        process.stderr.write(`model set to ${harness.model}\n\n`);
      } catch (error) {
        process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n\n`);
      }
      continue;
    }
    if (input === "/session") {
      process.stderr.write(
        sessionId ? `session ${sessionId} · ${harness.model} · ${harness.workspace.root}\n\n` : "no persistent session\n\n",
      );
      continue;
    }
    if (input === "/resume" || input.startsWith("/resume ")) {
      const query = input.slice("/resume".length).trim();
      if (!options.sessionStore) {
        process.stderr.write("sessions are disabled\n\n");
        continue;
      }
      if (!query) {
        process.stderr.write("usage: /resume <session-id-prefix>\n\n");
        continue;
      }
      try {
        const meta = await options.sessionStore.resolve(query);
        const loaded = await options.sessionStore.load(meta.id);
        sessionId = meta.id;
        history = loaded.messages;
        process.stderr.write(
          `resumed ${shortId(meta.id)} · ${loaded.messages.length} messages · ${meta.title}\n\n`,
        );
      } catch (error) {
        process.stderr.write(
          `${error instanceof Error ? error.message : String(error)}\n\n`,
        );
      }
      continue;
    }
    if (input === "/fork" || input.startsWith("/fork ")) {
      if (!options.sessionStore || !sessionId) {
        process.stderr.write("no persistent session to fork\n\n");
        continue;
      }
      const forkTitle = input.slice("/fork".length).trim() || undefined;
      try {
        const forked = await options.sessionStore.fork(sessionId, { title: forkTitle });
        const loaded = await options.sessionStore.load(forked.id);
        sessionId = forked.id;
        history = loaded.messages;
        process.stderr.write(`forked to ${shortId(forked.id)} · ${forked.title}\n\n`);
      } catch (error) {
        process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n\n`);
      }
      continue;
    }
    if (input === "/rename" || input.startsWith("/rename ")) {
      const nextTitle = input.slice("/rename".length).trim();
      if (!options.sessionStore || !sessionId) {
        process.stderr.write("no persistent session to rename\n\n");
        continue;
      }
      if (!nextTitle) {
        process.stderr.write("usage: /rename <title>\n\n");
        continue;
      }
      try {
        const meta = await options.sessionStore.rename(sessionId, nextTitle);
        process.stderr.write(`renamed ${shortId(meta.id)} to "${meta.title}"\n\n`);
      } catch (error) {
        process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n\n`);
      }
      continue;
    }
    if (input === "/delete" || input === "/rm") {
      if (!options.sessionStore || !sessionId) {
        process.stderr.write("no persistent session to delete\n\n");
        continue;
      }
      const answer = (await askLine(rl, `delete session ${shortId(sessionId)}? [y/N] `))
        ?.trim()
        .toLowerCase();
      if (answer !== "y" && answer !== "yes") {
        process.stderr.write("not deleted\n\n");
        continue;
      }
      try {
        await options.sessionStore.remove(sessionId);
        process.stderr.write(`deleted ${shortId(sessionId)}\n\n`);
      } catch (error) {
        process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n\n`);
        continue;
      }
      sessionId = undefined;
      history = [];
      process.stderr.write("starting a new in-memory conversation\n\n");
      continue;
    }
    if (input === "/undo") {
      try {
        const result = await new CheckpointStore().undo();
        process.stderr.write(
          `undid ${result.id} (${result.label}): ${result.restored.length} restored, ` +
            `${result.removed.length} removed${result.skipped.length ? `, ${result.skipped.length} skipped` : ""}\n\n`,
        );
      } catch (error) {
        process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n\n`);
      }
      continue;
    }
    if (input === "/new") {
      history = [];
      if (options.sessionStore) {
        sessionId = await harness.createSession("interactive chat");
        process.stderr.write(`new session ${sessionId}\n\n`);
      } else {
        sessionId = undefined;
        process.stderr.write("new in-memory conversation\n\n");
      }
      continue;
    }
    if (input === "/sessions") {
      const sessions = await harness.listSessions();
      const recent = sessions.slice(0, 10);
      if (recent.length === 0) process.stderr.write("no sessions\n\n");
      else {
        for (const session of recent) {
          process.stderr.write(
            `${session.id === sessionId ? "*" : " "} ${shortId(session.id)}  ${session.title}\n`,
          );
        }
        process.stderr.write("\n");
      }
      continue;
    }
    const matched = matchCommand(input, options.commands ?? []);
    if (matched) {
      input = expandCommand(matched.command, matched.args);
    } else if (input.startsWith("/")) {
      process.stderr.write(`unknown command: ${input} (try /help)\n\n`);
      continue;
    }
    const withFiles = await expandMentions(input, { workspace: harness.workspace.root });
    for (const warning of withFiles.warnings) process.stderr.write(`byt: ${warning}\n`);
    input = withFiles.text;

    const controller = new AbortController();
    currentController = controller;
    options.approvalState.controller = controller;
    let messages: ChatMessage[] | undefined;
    let wroteText = false;
    let endsWithNewline = true;
    running = true;
    try {
      const pendingImages = images;
      images = undefined;
      for await (const event of harness.stream(input, {
        sessionId,
        history: sessionId ? undefined : history,
        signal: controller.signal,
        ...(pendingImages ? { images: pendingImages } : {}),
      })) {
        switch (event.type) {
          case "text_delta":
            process.stdout.write(event.text);
            wroteText = true;
            endsWithNewline = event.text.endsWith("\n");
            break;
          case "tool_start":
            process.stderr.write(`\n→ ${event.name} ${preview(event.input)}\n`);
            break;
          case "tool_decision":
            if (!event.decision.allowed) process.stderr.write(`✗ ${event.name}: ${event.decision.reason}\n`);
            break;
          case "tool_result":
            if (!event.ok) process.stderr.write(`✗ ${event.name}: ${firstLine(event.content)}\n`);
            else process.stderr.write(`${indent(truncate(event.content, 1200))}\n`);
            break;
          case "usage": {
            const cost = formatCost(costOf(event.usage, harness.model, options.pricing));
            process.stderr.write(
              `tokens: ${event.usage.promptTokens} in / ${event.usage.completionTokens} out${cost ? ` · ${cost}` : ""}\n`,
            );
            break;
          }
          case "context_compact":
            process.stderr.write(`context: ${event.beforeTokens} → ${event.afterTokens} tokens\n`);
            break;
          case "error":
            process.stderr.write(`byt: ${event.error.message}\n`);
            break;
          case "done":
            messages = event.messages;
            break;
          default:
            break;
        }
      }
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") process.stderr.write("byt: aborted\n");
      else process.stderr.write(`byt: ${error instanceof Error ? error.message : String(error)}\n`);
    }
    running = false;
    currentController = undefined;
    if (!controller.signal.aborted) {
      const learned = await harness.autoLearnSkills().catch(() => undefined);
      for (const item of learned?.generated ?? []) {
        process.stderr.write(`learned skill ${item.name} (confidence ${item.confidence})\n`);
      }
    }
    if (!sessionId && messages) history = messages;
    if (wroteText && !endsWithNewline) process.stdout.write("\n");
    process.stdout.write("\n");
  }
  options.approvalState.ask = previousAsk;
  rl.close();
  return 0;
}

function askLine(rl: ReturnType<typeof createInterface>, prompt: string): Promise<string | null> {
  return new Promise((resolvePromise) => {
    let settled = false;
    const finish = (value: string | null): void => {
      if (settled) return;
      settled = true;
      rl.off("close", onClose);
      resolvePromise(value);
    };
    const onClose = (): void => finish(null);
    rl.once("close", onClose);
    rl.question(prompt, (answer) => finish(answer));
  });
}

async function askApprovalOnRl(
  rl: ReturnType<typeof createInterface>,
  request: PermissionRequest,
): Promise<Approval> {
  process.stderr.write(`\n? ${request.tool}: ${request.summary}\n`);
  const raw = await askLine(rl, "  allow? [y]es / [a]lways / [N]o ");
  if (raw === null) return "deny";
  const answer = raw.trim().toLowerCase();
  if (answer === "y" || answer === "yes") return "allow";
  if (answer === "a" || answer === "always") return "always";
  return "deny";
}

function preview(input: unknown): string {
  const text = JSON.stringify(input) ?? String(input);
  return truncate(text, 160);
}

function truncate(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit)}…`;
}

function indent(text: string): string {
  return text
    .split("\n")
    .map((line) => `  ${line}`)
    .join("\n");
}

function firstLine(text: string): string {
  return truncate(text.split("\n")[0] ?? text, 300);
}
