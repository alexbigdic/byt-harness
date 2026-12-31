#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { runAgent, type AgentEvent } from "./agent/loop.js";
import { buildSystemPrompt } from "./agent/prompt.js";
import { roleInstruction } from "./agent/roles.js";
import { chatMain } from "./chat.js";
import { HELP, parseArgs } from "./args.js";
import { doctorMain } from "./doctor.js";
import { initMain } from "./init.js";
import { exportMain } from "./export-cli.js";
import { sessionsMain } from "./sessions-cli.js";
import { evalMain } from "./eval/cli.js";
import {
  ConfigError,
  DEFAULT_SYSTEM_PROMPT,
  loadConfig,
  requireApiKeyForRemote,
} from "./config.js";
import { Harness } from "./harness.js";
import { PermissionGate, type Approval, type PermissionRequest } from "./permissions.js";
import { createProvider } from "./providers/index.js";
import type { ChatMessage, Usage } from "./providers/types.js";
import { repairHistory } from "./session/history.js";
import { replayTrace } from "./session/replay.js";
import { SessionNotFoundError, SessionStore } from "./session/store.js";
import type { RunState } from "./session/run-state.js";
import { JsonlTrace } from "./trace.js";
import { resolveMcpServers } from "./mcp/config.js";
import { McpManager } from "./mcp/manager.js";
import { createDefaultRegistry } from "./tools/index.js";
import { discoverSkills } from "./skills.js";
import { skillsMain } from "./skills-cli.js";
import { learnMain } from "./learn-cli.js";
import { registerToolPlugins } from "./tools/plugin.js";
import { ToolRegistry } from "./tools/registry.js";
import { mcpServeMain } from "./mcp/cli.js";
import { serveMain } from "./server/cli.js";
import type { SubagentRequest, SubagentResult } from "./tools/types.js";
import { Workspace, WorkspaceError } from "./workspace.js";
import { loadImageInputs } from "./images.js";
import { costOf } from "./pricing.js";
import { MemoryStore } from "./memory/store.js";
import { memoryMain } from "./memory-cli.js";
import { acpMain } from "./acp/cli.js";
import { undoMain } from "./undo-cli.js";
import { commandsMain } from "./commands-cli.js";
import { discoverCommands, expandCommand, matchCommand } from "./commands.js";
import { autoLearnSkills } from "./skills-autolearn.js";
import { expandMentions } from "./mentions.js";
import { CheckpointStore } from "./checkpoints.js";
import { HookRunner, loadHooks } from "./hooks.js";
import { hooksMain } from "./hooks-cli.js";
import { parseLspServers } from "./lsp/servers.js";
import { readVersion } from "./version.js";

async function main(argv: string[]): Promise<number> {
  if (argv[0] === "eval") return evalMain(argv.slice(1));
  if (argv[0] === "serve") return serveMain(argv.slice(1));
  if (argv[0] === "mcp-serve") return mcpServeMain(argv.slice(1));
  if (argv[0] === "skills") return skillsMain(argv.slice(1));
  if (argv[0] === "learn") return learnMain(argv.slice(1));
  if (argv[0] === "doctor") return doctorMain(argv.slice(1));
  if (argv[0] === "init") return initMain(argv.slice(1));
  if (argv[0] === "memory") return memoryMain(argv.slice(1));
  if (argv[0] === "acp") return acpMain(argv.slice(1));
  if (argv[0] === "undo") return undoMain(argv.slice(1));
  if (argv[0] === "hooks") return hooksMain(argv.slice(1));
  if (argv[0] === "commands") return commandsMain(argv.slice(1));
  if (argv[0] === "export") return exportMain(argv.slice(1));
  if (argv[0] === "sessions") return sessionsMain(argv.slice(1));
  const parsed = parseArgs(argv);
  if (parsed.kind === "error") {
    process.stderr.write(`byt: ${parsed.message}\nTry 'byt --help'.\n`);
    return 2;
  }
  if (parsed.kind === "help") {
    process.stdout.write(HELP);
    return 0;
  }
  if (parsed.kind === "version") {
    process.stdout.write(`${readVersion()}\n`);
    return 0;
  }
  if (parsed.kind === "replay") {
    try {
      await replayTrace(resolve(parsed.file));
      return 0;
    } catch (error) {
      process.stderr.write(`byt: cannot replay ${parsed.file}: ${messageOf(error)}\n`);
      return 1;
    }
  }

  if (parsed.noSandbox) process.env.BYT_SANDBOX = "off";

  let config;
  try {
    config = loadConfig({ overrides: parsed.overrides });
    requireApiKeyForRemote(config);
  } catch (error) {
    process.stderr.write(`byt: ${messageOf(error)}\n`);
    return 1;
  }

  const stdinIsTTY = process.stdin.isTTY === true;
  const tuiMode = parsed.tui;
  let prompt = parsed.prompt ?? (stdinIsTTY ? undefined : await readStdin());
  const resumeOnly =
    !tuiMode &&
    (parsed.resume !== undefined || parsed.continueSession) &&
    (prompt === undefined || prompt.trim() === "");
  const chatMode =
    parsed.prompt === undefined && stdinIsTTY && !parsed.print && !parsed.json && !tuiMode && !resumeOnly;
  if (tuiMode && (!stdinIsTTY || process.stdout.isTTY !== true)) {
    process.stderr.write("byt: --tui requires a TTY.\n");
    return 2;
  }
  if (resumeOnly && parsed.images.length > 0) {
    process.stderr.write("byt: --resume without a prompt cannot attach new images.\n");
    return 2;
  }
  if (!chatMode && !tuiMode && !resumeOnly && (prompt === undefined || prompt.trim() === "")) {
    process.stderr.write("byt: no prompt given.\nTry 'byt \"say hi\"' or 'byt --help'.\n");
    return 2;
  }

  let workspace: Workspace;
  try {
    workspace = new Workspace(parsed.workspace ?? process.cwd());
  } catch (error) {
    if (error instanceof WorkspaceError) {
      process.stderr.write(`byt: ${error.message}\n`);
      return 2;
    }
    throw error;
  }

  const autoLearn = {
    enabled: config.skillAutoLearn !== false && !parsed.noAutoLearn,
    threshold: config.skillAutoApproveThreshold ?? 0.7,
  };
  let customCommands;
  try {
    const discoveredCommands = await discoverCommands({ workspace: workspace.root });
    for (const warning of discoveredCommands.warnings) {
      if (!parsed.json) process.stderr.write(`byt: command warning: ${warning}\n`);
    }
    customCommands = discoveredCommands.commands;
  } catch (error) {
    process.stderr.write(`byt: cannot load custom commands: ${messageOf(error)}\n`);
    return 2;
  }
  if (prompt !== undefined) {
    const matched = matchCommand(prompt, customCommands);
    if (matched) prompt = expandCommand(matched.command, matched.args);
    const expanded = await expandMentions(prompt, { workspace: workspace.root });
    for (const warning of expanded.warnings) {
      if (!parsed.json) process.stderr.write(`byt: ${warning}\n`);
    }
    prompt = expanded.text;
  }

  const discoveredSkills = await discoverSkills({ workspace: workspace.root });
  if (discoveredSkills.warnings.length > 0 && !parsed.json) {
    for (const warning of discoveredSkills.warnings) {
      process.stderr.write(`byt: skill warning: ${warning}\n`);
    }
  }
  const skills = discoveredSkills.skills;

  const sessionStore = parsed.noSession ? undefined : new SessionStore();
  let sessionId: string | undefined;
  let history: ChatMessage[] = [];
  let resumed = false;
  let pendingResume: RunState | null = null;
  if (sessionStore) {
    try {
      if (parsed.resume !== undefined || parsed.continueSession) {
        const meta = parsed.resume !== undefined
          ? await sessionStore.resolve(parsed.resume, workspace.root)
          : await sessionStore.latest(workspace.root);
        if (!meta) {
          process.stderr.write("byt: no session found for this workspace.\n");
          return 2;
        }
        const loaded = await sessionStore.load(meta.id);
        history = repairHistory(loaded.messages.filter((message) => message.role !== "system"));
        sessionId = meta.id;
        resumed = true;
        if (resumeOnly) {
          pendingResume = await sessionStore.loadResumableRun(meta.id);
          if (!pendingResume) {
            process.stderr.write(
              `byt: session ${meta.id} has no interrupted run to resume; pass a prompt to continue it.\n`,
            );
            return 2;
          }
        }
        if (loaded.skippedLines > 0) {
          process.stderr.write(`byt: skipped ${loaded.skippedLines} invalid transcript line(s)\n`);
        }
      } else {
        const meta = await sessionStore.create({
          workspace: workspace.root,
          model: config.model,
          title: prompt ?? (tuiMode ? "interactive tui" : "interactive chat"),
        });
        sessionId = meta.id;
      }
    } catch (error) {
      if (error instanceof SessionNotFoundError) {
        process.stderr.write(`byt: ${error.message}\n`);
        return 2;
      }
      process.stderr.write(`byt: session error: ${messageOf(error)}\n`);
      return 1;
    }
  }

  const activeSession =
    sessionStore && sessionId ? { store: sessionStore, id: sessionId } : undefined;
  const artifactDir =
    sessionStore && sessionId ? join(sessionStore.dir(sessionId), "artifacts") : undefined;
  const jsonMode = parsed.json;
  const jsonlMode = parsed.jsonl;
  const quietMode = jsonMode || jsonlMode;
  const writeJsonl = (value: Record<string, unknown>): void => {
    process.stdout.write(`${JSON.stringify(value)}\n`);
  };
  const memory = MemoryStore.fromEnvironment();
  const checkpoints = new CheckpointStore();
  let userImages;
  try {
    userImages = await loadImageInputs(parsed.images);
  } catch (error) {
    process.stderr.write(`byt: ${messageOf(error)}\n`);
    return 2;
  }

  let lspServers;
  try {
    lspServers = parseLspServers(parsed.lsp);
  } catch (error) {
    process.stderr.write(`byt: ${messageOf(error)}\n`);
    return 2;
  }

  const interactive = !parsed.print && !quietMode && process.stdin.isTTY === true;
  const mode = parsed.permissionMode ?? "ask";
  const provider = createProvider({
    kind: config.provider,
    baseUrl: config.baseUrl,
    apiKey: config.apiKey,
    sessionId: sessionId ?? randomUUID(),
    maxTokens: config.maxTokens,
  });
  const registry = createDefaultRegistry(skills);
  try {
    await registerToolPlugins(registry, parsed.plugins);
  } catch (error) {
    process.stderr.write(`byt: ${messageOf(error)}\n`);
    return 1;
  }
  let mcpManager: McpManager | undefined;
  if (parsed.mcp.length > 0 || parsed.mcpConfig !== undefined) {
    try {
      const servers = resolveMcpServers(parsed.mcp, parsed.mcpConfig);
      mcpManager = await McpManager.start(servers);
      for (const tool of mcpManager.tools) registry.register(tool);
      if (interactive && !tuiMode) {
        process.stderr.write(`mcp: ${mcpManager.servers.join(", ")}\n`);
      }
    } catch (error) {
      await mcpManager?.close();
      process.stderr.write(`byt: MCP error: ${messageOf(error)}\n`);
      return 1;
    }
  }
  const childRegistry = new ToolRegistry(registry.list().filter((tool) => tool.name !== "subagent"));
  const approvalState: {
    controller: AbortController;
    ask?: (request: PermissionRequest) => Promise<Approval>;
  } = { controller: new AbortController() };
  const controller = new AbortController();
  approvalState.controller = controller;
  const loadedHooks = await loadHooks({
    workspace: workspace.root,
    allowWorkspaceHooks: parsed.allowWorkspaceHooks,
  });
  for (const warning of loadedHooks.warnings) {
    if (!parsed.json) process.stderr.write(`byt: hook warning: ${warning}\n`);
  }
  const hooks = new HookRunner(loadedHooks, {
    workspace: workspace.root,
    signal: controller.signal,
    ...(sessionId ? { sessionId } : {}),
  });
  const gate = new PermissionGate({
    mode,
    allowPatterns: parsed.allow,
    approver: interactive
      ? (request) =>
          approvalState.ask ? approvalState.ask(request) : askApproval(request, approvalState.controller)
      : undefined,
  });
  const tracePath =
    parsed.trace !== undefined
      ? resolve(parsed.trace)
      : activeSession
        ? join(activeSession.store.dir(activeSession.id), "trace.jsonl")
        : undefined;
  const trace = tracePath === undefined ? undefined : new JsonlTrace(tracePath);
  trace?.write({
    type: "run_start",
    model: pendingResume?.model ?? config.model,
    base_url: config.baseUrl,
    workspace: workspace.root,
    mode,
    prompt: prompt ?? "",
    session: sessionId,
  });
  if (sessionId && (resumeOnly || (interactive && !tuiMode))) {
    process.stderr.write(`session ${sessionId}${resumed ? " (resumed)" : ""}\n`);
  }
  const removeSigint = tuiMode ? (): void => {} : installSigint(controller, interactive);

  const systemPrompt =
    config.systemPrompt === DEFAULT_SYSTEM_PROMPT
      ? buildSystemPrompt({ workspace: workspace.root, mode, skills })
      : `${config.systemPrompt}\n\n${buildSystemPrompt({ workspace: workspace.root, mode, skills })}`;

  if (tuiMode) {
    const { runTui } = await import("./tui.js");
    const tuiHarness = new Harness({
      provider,
      model: config.model,
      workspace,
      registry,
      permission: gate,
      systemPrompt,
      sessionStore: sessionStore ?? null,
      lspServers,
      hooks,
      skillAutoLearn: autoLearn,
      contextWindow: parsed.contextWindow ?? config.contextWindow,
      maxTurns: parsed.maxTurns,
      maxTokens: config.maxTokens,
      maxTotalTokens: parsed.maxTotalTokens ?? config.maxTotalTokens,
      temperature: config.temperature,
      trace,
      artifactDir,
      memory,
      checkpoints,
    });
    try {
      return await runTui({
        harness: tuiHarness,
        commands: customCommands,
        images: userImages,
        sessionId,
        history,
        sessionStore: sessionStore ?? null,
        approvalState,
        initialPrompt: prompt,
        pricing: config.pricing,
      });
    } finally {
      removeSigint();
      await mcpManager?.close();
      trace?.write({ type: "run_end", code: 0 });
    }
  }

  if (chatMode) {
    const chatHarness = new Harness({
      provider,
      model: config.model,
      workspace,
      registry,
      permission: gate,
      systemPrompt,
      sessionStore: sessionStore ?? null,
      lspServers,
      hooks,
      contextWindow: parsed.contextWindow ?? config.contextWindow,
      maxTurns: parsed.maxTurns,
      maxTokens: config.maxTokens,
      maxTotalTokens: parsed.maxTotalTokens ?? config.maxTotalTokens,
      temperature: config.temperature,
      trace,
      artifactDir,
      memory,
      checkpoints,
    });
    try {
      return await chatMain({
        harness: chatHarness,
        commands: customCommands,
        images: userImages,
        sessionId,
        history,
        sessionStore: sessionStore ?? null,
        approvalState,
        pricing: config.pricing,
      });
    } finally {
      await mcpManager?.close();
      trace?.write({ type: "run_end", code: 0 });
    }
  }

  const runSubagent = async (request: SubagentRequest): Promise<SubagentResult> => {
    const childSystemPrompt = [
      "You are a focused subagent. Complete the assignment using tools, then return a concise result.",
      ...(roleInstruction(request.role) ? [roleInstruction(request.role)!] : []),
      "",
      buildSystemPrompt({ workspace: workspace.root, mode, skills }),
    ].join("\n");
    const child = new ToolRegistry(childRegistry.list());
    let text = "";
    let turns = 0;
    let usage: SubagentResult["usage"];
    for await (const event of runAgent({
      provider,
      model: config.model,
      systemPrompt: childSystemPrompt,
      userMessage: request.prompt,
      registry: child,
      gate,
      workspace,
      maxTurns: request.maxTurns ?? 12,
      maxTokens: config.maxTokens,
      temperature: config.temperature,
      signal: controller.signal,
      contextWindow: config.contextWindow,
      artifactDir,
    })) {
      if (event.type === "text_delta") text += event.text;
      else if (event.type === "turn") turns += 1;
      else if (event.type === "usage") {
        usage = {
          promptTokens: (usage?.promptTokens ?? 0) + event.usage.promptTokens,
          completionTokens: (usage?.completionTokens ?? 0) + event.usage.completionTokens,
          totalTokens: (usage?.totalTokens ?? 0) + event.usage.totalTokens,
        };
      } else if (event.type === "error") {
        throw event.error;
      }
    }
    return { text: text.trim() || "(no text)", turns, usage };
  };

  let wroteText = false;
  let endsWithNewline = true;
  let code = 0;
  let jsonText = "";
  let jsonUsage: Usage | null = null;
  let jsonTurns = 0;
  let jsonError: string | null = null;
  if (jsonlMode) {
    writeJsonl({
      type: "start",
      session: sessionId ?? null,
      model: pendingResume?.model ?? config.model,
      workspace: workspace.root,
    });
  }
  const effectiveModel = pendingResume?.model ?? config.model;
  const singleHarness = activeSession
    ? new Harness({
        provider,
        model: config.model,
        workspace,
        registry,
        permission: gate,
        systemPrompt,
        sessionStore: sessionStore ?? null,
        lspServers,
        hooks,
        contextWindow: parsed.contextWindow ?? config.contextWindow,
        maxTurns: parsed.maxTurns,
        maxTokens: config.maxTokens,
        maxTotalTokens: parsed.maxTotalTokens ?? config.maxTotalTokens,
        temperature: config.temperature,
        trace,
        artifactDir,
        memory,
        checkpoints,
      })
    : undefined;
  try {
    const events: AsyncGenerator<AgentEvent, void, void> =
      singleHarness && sessionId
        ? resumeOnly
          ? singleHarness.resume(sessionId, {
              signal: controller.signal,
              maxTurns: parsed.maxTurns,
              maxTotalTokens: parsed.maxTotalTokens ?? config.maxTotalTokens,
            })
          : singleHarness.stream(prompt ?? "", {
              sessionId,
              signal: controller.signal,
              ...(userImages ? { images: userImages } : {}),
              maxTurns: parsed.maxTurns,
              maxTotalTokens: parsed.maxTotalTokens ?? config.maxTotalTokens,
            })
        : runAgent({
            provider,
            model: config.model,
            systemPrompt,
            userMessage: prompt ?? "",
            userImages,
            registry,
            gate,
            workspace,
            maxTurns: parsed.maxTurns,
            maxTokens: config.maxTokens,
            maxTotalTokens: parsed.maxTotalTokens ?? config.maxTotalTokens,
            temperature: config.temperature,
            signal: controller.signal,
            trace,
            history,
            artifactDir,
            lspServers,
            hooks,
            contextWindow: parsed.contextWindow ?? config.contextWindow,
            memory,
            checkpoints,
            runSubagent,
          });
    for await (const event of events) {
      if (jsonlMode) {
        if (event.type === "error") {
          writeJsonl({ type: "error", message: event.error.message, name: event.error.name });
        } else if (event.type === "done") {
          writeJsonl({ type: "done", session: sessionId ?? null });
        } else {
          writeJsonl(event as unknown as Record<string, unknown>);
        }
      }
      switch (event.type) {
        case "text_delta":
          jsonText += event.text;
          if (!quietMode) {
            process.stdout.write(event.text);
            wroteText = true;
            endsWithNewline = event.text.endsWith("\n");
          }
          break;
        case "tool_start":
          if (interactive) {
            process.stderr.write(`\n→ ${event.name} ${preview(event.input)}\n`);
          }
          break;
        case "tool_decision":
          if (!event.decision.allowed) {
            process.stderr.write(`✗ ${event.name}: ${event.decision.reason}\n`);
          }
          break;
        case "tool_result":
          if (!event.ok) {
            process.stderr.write(`✗ ${event.name}: ${firstLine(event.content)}\n`);
          } else if (interactive) {
            process.stderr.write(`${indent(truncate(event.content, 2000))}\n`);
          }
          break;
        case "usage":
          jsonUsage = event.usage;
          if (interactive) {
            process.stderr.write(
              `tokens: ${event.usage.promptTokens} in / ${event.usage.completionTokens} out\n`,
            );
          }
          break;
        case "error":
          jsonError = event.error.message;
          if (event.error.name === "AbortError") {
            process.stderr.write("byt: aborted\n");
            code = 130;
          } else {
            process.stderr.write(`byt: ${event.error.message}\n`);
            code = 1;
          }
          trace?.write({ type: "run_error", message: event.error.message });
          break;
        case "done":
          break;
        case "turn":
          jsonTurns += 1;
          break;
        case "context_compact":
          if (interactive) {
            process.stderr.write(
              `context: ${event.beforeTokens} → ${event.afterTokens} tokens\n`,
            );
          }
          break;
      }
      if (event.type === "error" || event.type === "done") break;
    }
  } catch (error) {
    jsonError = messageOf(error);
    process.stderr.write(`byt: ${messageOf(error)}\n`);
    code = 1;
  } finally {
    removeSigint();
    await mcpManager?.close();
    trace?.write({ type: "run_end", code });
    if (activeSession) {
      try {
        await activeSession.store.touch(activeSession.id);
      } catch (error) {
        process.stderr.write(`byt: could not update session: ${messageOf(error)}\n`);
      }
    }
    if (jsonlMode) {
      writeJsonl({
        type: "summary",
        ok: code === 0,
        session: sessionId ?? null,
        turns: jsonTurns,
        usage: jsonUsage,
        cost: costOf(jsonUsage, effectiveModel, config.pricing) ?? null,
        error: jsonError,
      });
    } else if (jsonMode) {
      process.stdout.write(
        `${JSON.stringify({
          ok: code === 0,
          text: jsonText,
          session: sessionId ?? null,
          turns: jsonTurns,
          usage: jsonUsage,
          cost: costOf(jsonUsage, effectiveModel, config.pricing) ?? null,
          error: jsonError,
        })}\n`,
      );
    } else if (wroteText && !endsWithNewline) {
      process.stdout.write("\n");
    }
  }
  if (code === 0 && autoLearn.enabled && !chatMode && !tuiMode && !resumeOnly) {
    try {
      const outcome = await autoLearnSkills({
        workspace: workspace.root,
        provider,
        model: config.model,
        threshold: autoLearn.threshold,
      });
      if (outcome.generated.length > 0 && !jsonMode) {
        process.stderr.write(
          `learned ${outcome.generated.length} skill(s): ${outcome.generated.map((item) => item.name).join(", ")}\n`,
        );
      }
    } catch (error) {
      if (!jsonMode) process.stderr.write(`byt: skill learning skipped: ${messageOf(error)}\n`);
    }
  }
  return code;
}

async function askApproval(
  request: PermissionRequest,
  controller: AbortController,
): Promise<Approval> {
  process.stderr.write(`\n? ${request.tool}: ${request.summary}\n`);
  const answer = (await askLine("  allow? [y]es / [a]lways / [N]o ", controller))
    .trim()
    .toLowerCase();
  if (answer === "y" || answer === "yes") return "allow";
  if (answer === "a" || answer === "always") return "always";
  return "deny";
}

function askLine(prompt: string, controller: AbortController): Promise<string> {
  return new Promise((resolvePromise) => {
    const rl = createInterface({ input: process.stdin, output: process.stderr });
    let settled = false;
    const onAbort = (): void => finish("");
    const finish = (value: string): void => {
      if (settled) return;
      settled = true;
      controller.signal.removeEventListener("abort", onAbort);
      rl.close();
      resolvePromise(value);
    };
    controller.signal.addEventListener("abort", onAbort, { once: true });
    rl.on("SIGINT", () => {
      controller.abort();
      finish("");
    });
    rl.on("close", () => finish(""));
    rl.question(prompt, (answer) => finish(answer));
  });
}

function installSigint(controller: AbortController, interactive: boolean): () => void {
  let presses = 0;
  const handler = (): void => {
    presses += 1;
    if (presses === 1) {
      controller.abort();
      if (interactive) {
        process.stderr.write("\nAborting… press Ctrl-C again to force quit.\n");
      }
    } else {
      process.exit(130);
    }
  };
  process.on("SIGINT", handler);
  return () => process.off("SIGINT", handler);
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : (chunk as Buffer));
  }
  return Buffer.concat(chunks).toString("utf8").trim();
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
  const line = text.split("\n")[0] ?? text;
  return truncate(line, 300);
}

function messageOf(error: unknown): string {
  if (error instanceof ConfigError) return error.message;
  if (error instanceof Error) return error.message;
  return String(error);
}

main(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    process.stderr.write(`byt: ${messageOf(error)}\n`);
    process.exitCode = 1;
  });
