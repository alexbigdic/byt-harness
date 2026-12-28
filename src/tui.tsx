import React, { useEffect, useRef, useState } from "react";
import { Box, Text, render, useApp, useInput, useStdout } from "ink";
import type { AgentEvent } from "./agent/loop.js";
import type { Harness } from "./harness.js";
import type { Approval, PermissionRequest } from "./permissions.js";
import type { ChatMessage, ImageInput, Usage } from "./providers/types.js";
import { CheckpointStore } from "./checkpoints.js";
import { discoverSkills } from "./skills.js";
import { approveDraft, listDrafts, readDraft, rejectDraft } from "./skills-drafts.js";
import { expandCommand, matchCommand, type CustomCommand } from "./commands.js";
import { expandMentions } from "./mentions.js";
import { costOf, formatCost, type PricingTable } from "./pricing.js";
import {
  completeMention,
  insertFileMention,
  listWorkspaceFiles,
  mentionAt,
  rankFiles,
} from "./tui/files.js";
import { shortId, type SessionStore } from "./session/store.js";
import {
  approvalText,
  clip,
  firstLine,
  inlineTokens,
  parseMarkdown,
  toolResultText,
  toolStartText,
} from "./tui/format.js";

export interface TuiOptions {
  harness: Harness;
  images?: ImageInput[];
  sessionId?: string;
  history: ChatMessage[];
  sessionStore: SessionStore | null;
  approvalState: {
    controller: AbortController;
    ask?: (request: PermissionRequest) => Promise<Approval>;
  };
  initialPrompt?: string;
  /** Custom prompt commands discovered from .byt/commands. */
  commands?: CustomCommand[];
  /** Optional per-model prices (USD per 1M tokens) for cost display. */
  pricing?: PricingTable;
}

type EntryKind = "user" | "assistant" | "tool" | "error" | "info";

interface Entry {
  id: number;
  kind: EntryKind;
  text: string;
}

const MAX_ENTRIES = 80;

export async function runTui(options: TuiOptions): Promise<number> {
  // The CLI already verified stdin/stdout are TTYs. Explicitly enable
  // interactive mode so a CI=true environment with a real pty still renders.
  const app = render(<TuiApp {...options} />, {
    exitOnCtrlC: false,
    maxFps: 30,
    interactive: true,
  });
  await app.waitUntilExit();
  return 0;
}

function TuiApp({
  harness,
  images: initialImages,
  sessionId: initialSessionId,
  history: initialHistory,
  sessionStore,
  approvalState,
  initialPrompt,
  commands,
  pricing,
}: TuiOptions): React.ReactElement {
  const { exit } = useApp();
  const { stdout } = useStdout();
  const out = stdout as NodeJS.WriteStream;
  const [size, setSize] = useState(() => ({
    columns: out.columns ?? 80,
    rows: out.rows ?? 24,
  }));
  const [entries, setEntries] = useState<Entry[]>([]);
  const [streaming, setStreaming] = useState("");
  const [input, setInput] = useState("");
  const [cursor, setCursor] = useState(0);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("ready");
  const [usage, setUsage] = useState<Usage | null>(null);
  const [modelName, setModelName] = useState(harness.model);
  const [workspaceFiles, setWorkspaceFiles] = useState<string[]>([]);
  const [filesLoaded, setFilesLoaded] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerQuery, setPickerQuery] = useState("");
  const [pickerIndex, setPickerIndex] = useState(0);
  const completionIndex = useRef(0);
  const [sessionId, setSessionId] = useState(initialSessionId);
  const [approval, setApproval] = useState<PermissionRequest | null>(null);
  const [scrollOffset, setScrollOffset] = useState(0);

  const nextId = useRef(1);
  const inputRef = useRef("");
  const cursorRef = useRef(0);
  const busyRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const approvalResolve = useRef<((approval: Approval) => void) | null>(null);
  const sessionRef = useRef(initialSessionId);
  const messagesRef = useRef<ChatMessage[]>(initialHistory);
  const inputHistory = useRef<string[]>([]);
  const historyIndex = useRef(0);
  const startedRef = useRef(false);
  const pendingDeleteRef = useRef<string | null>(null);
  const imagesRef = useRef(initialImages);
  const commandsRef = useRef(commands ?? []);

  useEffect(() => {
    setFilesLoaded(false);
    void listWorkspaceFiles(harness.workspace.root, { limit: 5000 }).then((files) => {
      setWorkspaceFiles(files);
      setFilesLoaded(true);
    });
  }, [harness.workspace.root]);

  useEffect(() => {
    if (!out.isTTY) return;
    out.write("\x1b[?1049h\x1b[H");
    return () => {
      out.write("\x1b[?1049l");
    };
  }, [out]);

  useEffect(() => {
    const onResize = (): void => {
      setSize({ columns: out.columns ?? 80, rows: out.rows ?? 24 });
    };
    out.on("resize", onResize);
    return () => {
      out.off("resize", onResize);
    };
  }, [out]);

  useEffect(() => {
    approvalState.ask = (request) =>
      new Promise<Approval>((resolve) => {
        approvalResolve.current = resolve;
        setApproval(request);
        setStatus("approval required");
      });
    return () => {
      approvalState.ask = undefined;
      approvalResolve.current?.("deny");
      approvalResolve.current = null;
      abortRef.current?.abort();
    };
  }, [approvalState]);

  function setEditor(value: string, position = cursorRef.current): void {
    const next = Math.max(0, Math.min(value.length, position));
    if (value !== inputRef.current) completionIndex.current = 0;
    inputRef.current = value;
    cursorRef.current = next;
    setInput(value);
    setCursor(next);
  }

  function addEntry(kind: EntryKind, text: string): void {
    const id = nextId.current;
    nextId.current += 1;
    setEntries((previous) => [...previous, { id, kind, text }].slice(-MAX_ENTRIES));
    setScrollOffset(0);
  }

  function completeApproval(decision: Approval): void {
    const resolve = approvalResolve.current;
    approvalResolve.current = null;
    setApproval(null);
    setStatus(decision === "deny" ? "denied" : "approved");
    resolve?.(decision);
  }

  async function submitPrompt(raw: string): Promise<void> {
    let prompt = raw.trim();
    if (prompt === "" || busyRef.current || approval) return;
    const matched = matchCommand(prompt, commandsRef.current);
    if (matched) prompt = expandCommand(matched.command, matched.args);
    if (prompt.includes("@")) {
      const withFiles = await expandMentions(prompt, { workspace: harness.workspace.root });
      for (const warning of withFiles.warnings) addEntry("info", warning);
      prompt = withFiles.text;
    }
    if (prompt.startsWith("/")) {
      setEditor("", 0);
      try {
        await runCommand(prompt);
      } catch (error) {
        addEntry("error", error instanceof Error ? error.message : String(error));
      }
      return;
    }

    addEntry("user", prompt);
    inputHistory.current = [...inputHistory.current, prompt].slice(-50);
    historyIndex.current = inputHistory.current.length;
    setEditor("", 0);
    busyRef.current = true;
    setBusy(true);
    setStatus("thinking…");
    setStreaming("");
    const controller = new AbortController();
    abortRef.current = controller;
    let text = "";
    let failed = false;

    try {
      const pendingImages = imagesRef.current;
      imagesRef.current = undefined;
      for await (const event of harness.stream(prompt, {
        signal: controller.signal,
        ...(pendingImages ? { images: pendingImages } : {}),
        ...(sessionRef.current
          ? { sessionId: sessionRef.current }
          : { history: messagesRef.current }),
      })) {
        handleEvent(event);
        if (event.type === "done") messagesRef.current = event.messages;
        if (event.type === "text_delta") text += event.text;
      }
    } catch (error) {
      failed = true;
      if (error instanceof Error && error.name === "AbortError") {
        addEntry("info", "aborted");
      } else {
        addEntry("error", error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (text.trim() !== "") addEntry("assistant", text.trim());
      if (!failed && text.trim() === "") setStatus("ready");
      setStreaming("");
      if (!controller.signal.aborted) {
        void harness.autoLearnSkills().then((learned) => {
          for (const item of learned?.generated ?? []) {
            addEntry("info", `learned skill ${item.name} (confidence ${item.confidence})`);
          }
        }).catch(() => undefined);
      }
      busyRef.current = false;
      setBusy(false);
      abortRef.current = null;
      if (!failed) setStatus("ready");
    }
  }

  function handleEvent(event: AgentEvent): void {
    switch (event.type) {
      case "text_delta":
        setStreaming((previous) => previous + event.text);
        break;
      case "tool_start":
        addEntry("tool", `→ ${toolStartText(event.name, event.input)}`);
        setStatus(`tool: ${event.name}`);
        break;
      case "tool_decision":
        if (!event.decision.allowed) {
          addEntry("error", `✗ ${event.name}: ${event.decision.reason}`);
        }
        break;
      case "tool_result":
        if (!event.ok) {
          addEntry("error", `✗ ${event.name}: ${firstLine(event.content, 240)}`);
        } else if (event.content.trim() !== "") {
          addEntry("tool", `  ↳ ${event.name}\n${toolResultText(event.content, 5)}`);
        }
        break;
      case "usage":
        setUsage((previous) => addUsage(previous, event.usage));
        break;
      case "context_compact":
        addEntry("info", `context compacted ${event.beforeTokens} → ${event.afterTokens} tokens`);
        break;
      case "turn":
        setStatus(`turn ${event.index}`);
        break;
      case "error":
        addEntry("error", event.error.message);
        break;
      case "done":
        break;
    }
  }

  async function runCommand(command: string): Promise<void> {
    const name = command.split(/\s+/, 1)[0]?.toLowerCase() ?? command;
    switch (name) {
      case "/exit":
      case "/quit":
        exit();
        return;
      case "/clear":
        setEntries([]);
        setScrollOffset(0);
        return;
      case "/help":
        addEntry(
          "info",
          "/help · /clear · /new · /resume · /rename · /fork · /delete · /undo · /model · /skills · /session · /sessions · /exit\n" +
            "Enter send · Ctrl+J newline · paste keeps newlines\n" +
            "Ctrl+P file picker · ↑↓ input history · PgUp/PgDn scroll · Ctrl+C cancel/exit",
        );
        return;
      case "/skills": {
        const rest = command.slice(name.length).trim();
        const [action, target] = rest.split(/\s+/, 2);
        const root = harness.workspace.root;
        try {
          if (!action) {
            const active = await discoverSkills({ workspace: root });
            const drafts = await listDrafts(root);
            const lines = [
              `active (${active.skills.length}): ${active.skills.map((skill) => skill.name).join(", ") || "none"}`,
              `drafts (${drafts.drafts.length}):`,
              ...drafts.drafts.map((draft) => `  ${draft.name} · confidence ${draft.confidence}`),
              "Use /skills approve|reject|show <name>.",
            ];
            addEntry("info", lines.join("\n"));
          } else if (action === "approve" || action === "reject") {
            if (!target) {
              addEntry("info", `usage: /skills ${action} <name>`);
              return;
            }
            if (action === "approve") {
              const skill = await approveDraft(root, target);
              addEntry("info", `approved ${skill.name} → ${skill.dir}`);
            } else {
              await rejectDraft(root, target);
              addEntry("info", `rejected ${target}`);
            }
          } else if (action === "show") {
            if (!target) {
              addEntry("info", "usage: /skills show <name>");
              return;
            }
            const { raw } = await readDraft(root, target);
            addEntry("info", raw);
          } else {
            addEntry("info", "usage: /skills [approve|reject|show] <name>");
          }
        } catch (error) {
          addEntry("error", error instanceof Error ? error.message : String(error));
        }
        return;
      }
      case "/model": {
        const next = command.slice("/model".length).trim();
        if (!next) {
          addEntry("info", `model ${harness.model}`);
          return;
        }
        try {
          harness.setModel(next);
          setModelName(harness.model);
          addEntry("info", `model set to ${harness.model}`);
        } catch (error) {
          addEntry("error", error instanceof Error ? error.message : String(error));
        }
        return;
      }
      case "/session":
        addEntry("info", `session ${sessionId ?? "ephemeral"} · ${harness.model} · ${harness.workspace.root}`);
        return;
      case "/sessions": {
        if (!sessionStore) {
          addEntry("info", "sessions are disabled (--no-session)");
          return;
        }
        const sessions = await sessionStore.list();
        addEntry(
          "info",
          sessions.length === 0
            ? "no sessions"
            : sessions
                .slice(0, 10)
                .map((meta) => `${shortId(meta.id)}  ${meta.title}`)
                .join("\n"),
        );
        return;
      }
      case "/resume": {
        if (!sessionStore) {
          addEntry("info", "sessions are disabled (--no-session)");
          return;
        }
        const query = command.slice(name.length).trim();
        if (query === "") {
          addEntry("info", "usage: /resume <session-id-prefix>");
          return;
        }
        let target;
        try {
          target = await sessionStore.resolve(query);
        } catch (error) {
          addEntry("error", error instanceof Error ? error.message : `session not found: ${query}`);
          return;
        }
        const loaded = await sessionStore.load(target.id);
        sessionRef.current = target.id;
        setSessionId(target.id);
        messagesRef.current = loaded.messages;
        setUsage(null);
        setEntries([
          {
            id: nextId.current++,
            kind: "info",
            text: `resumed ${target.id} · ${loaded.messages.length} messages · ${target.title}`,
          },
        ]);
        return;
      }
      case "/fork": {
        if (!harness.sessionStore || !sessionRef.current) {
          addEntry("info", "no persistent session to fork");
          return;
        }
        const forkTitle = command.slice("/fork".length).trim() || undefined;
        try {
          const forked = await harness.sessionStore.fork(sessionRef.current, { title: forkTitle });
          const loaded = await harness.sessionStore.load(forked.id);
          sessionRef.current = forked.id;
          setSessionId(forked.id);
          messagesRef.current = loaded.messages;
          addEntry("info", `forked to ${forked.id.slice(0, 8)} · ${forked.title}`);
        } catch (error) {
          addEntry("error", error instanceof Error ? error.message : String(error));
        }
        return;
      }
      case "/rename": {
        const nextTitle = command.slice("/rename".length).trim();
        if (!harness.sessionStore || !sessionRef.current) {
          addEntry("info", "no persistent session to rename");
          return;
        }
        if (!nextTitle) {
          addEntry("info", "usage: /rename <title>");
          return;
        }
        try {
          const meta = await harness.sessionStore.rename(sessionRef.current, nextTitle);
          addEntry("info", `renamed ${meta.id.slice(0, 8)} to "${meta.title}"`);
        } catch (error) {
          addEntry("error", error instanceof Error ? error.message : String(error));
        }
        return;
      }
      case "/delete": {
        if (!harness.sessionStore || !sessionRef.current) {
          addEntry("info", "no persistent session to delete");
          return;
        }
        const argument = command.slice("/delete".length).trim();
        if (argument !== "confirm" || pendingDeleteRef.current !== sessionRef.current) {
          pendingDeleteRef.current = sessionRef.current;
          addEntry(
            "info",
            `Run /delete confirm to delete session ${sessionRef.current.slice(0, 8)}.`,
          );
          return;
        }
        const deleted = sessionRef.current;
        try {
          await harness.sessionStore.remove(deleted);
        } catch (error) {
          addEntry("error", error instanceof Error ? error.message : String(error));
          return;
        }
        pendingDeleteRef.current = null;
        sessionRef.current = undefined;
        setSessionId(undefined);
        messagesRef.current = [];
        setUsage(null);
        setEntries([{ id: nextId.current++, kind: "info", text: `deleted ${deleted.slice(0, 8)}; new conversation` }]);
        return;
      }
      case "/undo": {
        try {
          const result = await new CheckpointStore().undo();
          addEntry(
            "info",
            `undid ${result.id} (${result.label}): ${result.restored.length} restored, ` +
              `${result.removed.length} removed${result.skipped.length ? `, ${result.skipped.length} skipped` : ""}`,
          );
        } catch (error) {
          addEntry("error", error instanceof Error ? error.message : String(error));
        }
        return;
      }
      case "/new": {
        if (!harness.sessionStore) {
          addEntry("info", "sessions are disabled (--no-session)");
          return;
        }
        const id = await harness.createSession("tui chat");
        sessionRef.current = id;
        setSessionId(id);
        messagesRef.current = [];
        setEntries([{ id: nextId.current++, kind: "info", text: `new session ${id}` }]);
        setUsage(null);
        return;
      }
      default:
        addEntry("error", `unknown command: ${name} (try /help)`);
    }
  }

  function mentionMatches(): string[] {
    const mention = mentionAt(inputRef.current, cursorRef.current);
    if (!mention || workspaceFiles.length === 0) return [];
    return rankFiles(workspaceFiles, mention.query, 5);
  }

  function pickerFiles(): string[] {
    if (!pickerOpen) return [];
    return rankFiles(workspaceFiles, pickerQuery, 8);
  }

  function openPicker(): void {
    const mention = mentionAt(inputRef.current, cursorRef.current);
    setPickerQuery(mention ? mention.query : "");
    setPickerIndex(0);
    setPickerOpen(true);
  }

  function closePicker(): void {
    setPickerOpen(false);
    setPickerQuery("");
    setPickerIndex(0);
  }

  function choosePickerFile(path: string): void {
    const next = insertFileMention(inputRef.current, cursorRef.current, path);
    setEditor(next.input, next.cursor);
    closePicker();
    setStatus(`inserted @${path}`);
  }

  function completeMentionAtCursor(): boolean {
    const matches = mentionMatches();
    if (matches.length === 0) return false;
    const index = completionIndex.current % matches.length;
    const next = completeMention(inputRef.current, cursorRef.current, matches[index]!);
    setEditor(next.input, next.cursor);
    // setEditor resets the index for a changed value; keep cycling here.
    completionIndex.current = index + 1;
    return true;
  }

  function insertText(value: string): void {
    if (value === "") return;
    const position = cursorRef.current;
    const current = inputRef.current;
    setEditor(current.slice(0, position) + value + current.slice(position), position + value.length);
  }

  function deleteBackward(): void {
    const position = cursorRef.current;
    if (position === 0) return;
    const current = inputRef.current;
    setEditor(current.slice(0, position - 1) + current.slice(position), position - 1);
  }

  function deleteForward(): void {
    const position = cursorRef.current;
    const current = inputRef.current;
    setEditor(current.slice(0, position) + current.slice(position + 1), position);
  }

  useInput((value, key) => {
    if (approval) {
      if (value === "y" || value === "Y") completeApproval("allow");
      else if (value === "a" || value === "A") completeApproval("always");
      else if (value === "n" || value === "N" || key.escape) completeApproval("deny");
      else if (key.ctrl && value === "c") completeApproval("deny");
      return;
    }

    if (busy) {
      if (key.ctrl && value === "c") {
        setStatus("cancelling…");
        abortRef.current?.abort();
      }
      return;
    }

    if (key.ctrl && value === "c") {
      exit();
      return;
    }
    if (pickerOpen) {
      if (key.escape || (key.ctrl && value === "p")) {
        closePicker();
        return;
      }
      if (key.return) {
        const matches = pickerFiles();
        const selected = matches[Math.min(pickerIndex, matches.length - 1)];
        if (selected) choosePickerFile(selected);
        return;
      }
      if (key.upArrow) {
        const count = pickerFiles().length;
        if (count > 0) setPickerIndex((pickerIndex - 1 + count) % count);
        return;
      }
      if (key.downArrow || key.tab) {
        const count = pickerFiles().length;
        if (count > 0) setPickerIndex((pickerIndex + 1) % count);
        return;
      }
      if (key.backspace || key.delete) {
        setPickerQuery((query) => query.slice(0, -1));
        setPickerIndex(0);
        return;
      }
      if (key.ctrl || key.meta) return;
      if (value && !value.includes("\r") && !value.includes("\n")) {
        setPickerQuery((query) => query + value);
        setPickerIndex(0);
      }
      return;
    }
    if (key.ctrl && value === "p") {
      openPicker();
      return;
    }
    if (key.ctrl && value === "l") {
      setEntries([]);
      setScrollOffset(0);
      return;
    }
    if (key.pageUp) {
      setScrollOffset((previous) => previous + 4);
      return;
    }
    if (key.pageDown) {
      setScrollOffset((previous) => Math.max(0, previous - 4));
      return;
    }
    if (key.return) {
      void submitPrompt(inputRef.current);
      return;
    }
    if (value.endsWith("\r") || value.endsWith("\r\n")) {
      insertText(value.replace(/\r\n$/, "").replace(/\r$/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n"));
      void submitPrompt(inputRef.current);
      return;
    }
    if (key.ctrl && (value === "j" || value === "\n")) {
      insertText("\n");
      return;
    }
    if (value.includes("\r") || value.includes("\n")) {
      insertText(value.replace(/\r\n/g, "\n").replace(/\r/g, "\n"));
      return;
    }
    if (key.upArrow) {
      if (inputHistory.current.length === 0) return;
      historyIndex.current = Math.max(0, historyIndex.current - 1);
      const value = inputHistory.current[historyIndex.current] ?? inputRef.current;
      setEditor(value, value.length);
      return;
    }
    if (key.downArrow) {
      if (inputHistory.current.length === 0) return;
      historyIndex.current = Math.min(inputHistory.current.length, historyIndex.current + 1);
      const value = inputHistory.current[historyIndex.current] ?? "";
      setEditor(value, value.length);
      return;
    }
    if (key.leftArrow) {
      setEditor(inputRef.current, cursorRef.current - 1);
      return;
    }
    if (key.rightArrow) {
      setEditor(inputRef.current, cursorRef.current + 1);
      return;
    }
    if (key.backspace) {
      deleteBackward();
      return;
    }
    if (key.delete) {
      deleteForward();
      return;
    }
    if (key.tab) {
      completeMentionAtCursor();
      return;
    }
    if (!key.ctrl && !key.meta && !key.escape) insertText(value);
  });

  useEffect(() => {
    if (!initialPrompt || startedRef.current) return;
    startedRef.current = true;
    void submitPrompt(initialPrompt);
  }, []);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const columns = Math.max(20, size.columns);
  const rows = Math.max(12, size.rows);
  const approvalHeight = approval ? Math.min(10, Math.max(4, Math.floor(rows / 3))) : 0;
  const files = pickerFiles();
  const pickerHeight = pickerOpen
    ? Math.min(1 + Math.max(1, files.length), Math.max(2, rows - 14 - approvalHeight))
    : 0;
  const bodyHeight = Math.max(4, rows - 8 - approvalHeight - pickerHeight);
  const pickerCapacity = Math.max(1, pickerHeight - 1);
  const selectedPicker = Math.min(pickerIndex, Math.max(0, files.length - 1));
  const pickerStart = Math.max(
    0,
    Math.min(selectedPicker - pickerCapacity + 1, files.length - pickerCapacity),
  );
  const visiblePicker = files.slice(pickerStart, pickerStart + pickerCapacity);
  const visibleCount = Math.max(2, Math.floor(bodyHeight / 2));
  const start = Math.max(0, entries.length - visibleCount - scrollOffset);
  const visible = entries.slice(start, start + visibleCount);
  const cost = formatCost(costOf(usage, harness.model, pricing));
  const usageText = usage
    ? `${usage.promptTokens} in / ${usage.completionTokens} out${cost ? ` · ${cost}` : ""}`
    : "no tokens yet";
  const hint = approval
    ? "y allow · a always · n deny"
    : busy
      ? "Ctrl+C cancel"
      : pickerOpen
        ? "Enter insert · ↑↓ select · Esc cancel"
        : "Enter send · Ctrl+J newline · Ctrl+P files · PgUp/PgDn scroll · /help";
  const statusText = clip(
    `${status} · session ${sessionId ? sessionId.slice(sessionId.indexOf('-') + 1) : "ephemeral"} · ${usageText} · ${hint}`,
    columns - 2,
  );

  return (
    <Box flexDirection="column" width={columns} height={rows}>
      <Box borderStyle="round" borderColor="cyan" paddingX={1} height={3}>
        <Text wrap="truncate-end">
          <Text bold color="cyan">byt-harness</Text>
          <Text dimColor> · {modelName} · {harness.permissionMode} · {harness.workspace.root}</Text>
        </Text>
      </Box>

      <Box flexDirection="column" height={bodyHeight} overflow="hidden" justifyContent="flex-end" paddingX={1}>
        {entries.length === 0 && streaming === "" ? (
          <Text dimColor>Type a message. The agent can read files, search, run commands and edit with approval.</Text>
        ) : null}
        {visible.map((entry) => (
          <EntryView key={entry.id} entry={entry} />
        ))}
        {streaming !== "" ? <MarkdownView text={streaming} /> : null}
      </Box>

      {approval ? <ApprovalView request={approval} height={approvalHeight} /> : null}

      {!approval && !busy && !pickerOpen && mentionMatches().length > 0 ? (
        <Box flexDirection="column" paddingX={1}>
          <Text dimColor>Tab 补全文件：</Text>
          {mentionMatches().map((file) => (
            <Text key={file} dimColor>
              {"  "}
              {file}
            </Text>
          ))}
        </Box>
      ) : null}

      {pickerOpen ? (
        <Box flexDirection="column" height={pickerHeight} paddingX={1}>
          <Text dimColor wrap="truncate-end">
            Files{pickerQuery ? ` · filter: ${clip(pickerQuery, columns - 30)}` : ""} · type to filter · Enter insert
          </Text>
          {!filesLoaded ? (
            <Text dimColor>  loading workspace files…</Text>
          ) : files.length === 0 ? (
            <Text dimColor>  no matching files</Text>
          ) : (
            visiblePicker.map((file, index) => {
              const selected = pickerStart + index === selectedPicker;
              return (
                <Text key={file} wrap="truncate-end" color={selected ? "cyan" : undefined} dimColor={!selected}>
                  {selected ? "› " : "  "}
                  {file}
                </Text>
              );
            })
          )}
        </Box>
      ) : null}

      <Box borderStyle="round" borderColor={approval ? "yellow" : busy ? "gray" : "cyan"} paddingX={1} height={4} flexDirection="column">
        {approval ? (
          <>
            <Text color="yellow" wrap="truncate-end">? {approval.tool}: {firstLine(approval.summary, columns - 6)}</Text>
            <Text dimColor>[y] allow once · [a] always this session · [n] deny</Text>
          </>
        ) : (
          <>
            <Text wrap="wrap">
              <Text color={busy ? "gray" : "green"}>{busy ? "… " : "› "}</Text>
              {input.slice(0, cursor)}
              <Text inverse>{input[cursor] ?? " "}</Text>
              {input.slice(cursor + 1)}
            </Text>
            <Text dimColor>{busy ? "working…" : "Enter to send"}</Text>
          </>
        )}
      </Box>

      <Box paddingX={1}>
        <Text dimColor wrap="truncate-end">{statusText}</Text>
      </Box>
    </Box>
  );
}

function EntryView({ entry }: { entry: Entry }): React.ReactElement {
  switch (entry.kind) {
    case "user":
      return <Text color="cyan" bold>› {entry.text}</Text>;
    case "assistant":
      return <MarkdownView text={entry.text} />;
    case "tool":
      return <ToolEntry text={entry.text} />;
    case "error":
      return <Text color="red">{entry.text}</Text>;
    case "info":
      return <Text dimColor>{entry.text}</Text>;
  }
}

function MarkdownView({ text }: { text: string }): React.ReactElement {
  return (
    <Box flexDirection="column">
      {parseMarkdown(text).map((block, index) => {
        switch (block.kind) {
          case "code":
            return (
              <Box key={index} flexDirection="column" paddingLeft={1}>
                {block.language ? <Text dimColor>{block.language}</Text> : null}
                <Text color="gray">{block.text}</Text>
              </Box>
            );
          case "heading":
            return (
              <Text key={index} bold color="cyan">
                <InlineText text={block.text} />
              </Text>
            );
          case "bullet":
            return (
              <Text key={index}>
                {"  • "}
                <InlineText text={block.text} />
              </Text>
            );
          case "quote":
            return (
              <Text key={index} dimColor>
                {"  │ "}
                <InlineText text={block.text} />
              </Text>
            );
          case "rule":
            return <Text key={index} dimColor>{"  ────────────────────"}</Text>;
          case "paragraph":
            return (
              <Text key={index} wrap="wrap">
                <InlineText text={block.text} />
              </Text>
            );
        }
      })}
    </Box>
  );
}

function InlineText({ text }: { text: string }): React.ReactElement {
  return (
    <Text>
      {inlineTokens(text).map((token, index) =>
        token.code ? (
          <Text key={index} color="yellow">{token.text}</Text>
        ) : token.bold ? (
          <Text key={index} bold>{token.text}</Text>
        ) : (
          <Text key={index}>{token.text}</Text>
        ),
      )}
    </Text>
  );
}

function ToolEntry({ text }: { text: string }): React.ReactElement {
  const lines = text.split("\n").slice(0, 12);
  return (
    <Box flexDirection="column">
      {lines.map((line, index) => (
        <Text
          key={index}
          dimColor={index === 0 || (!line.startsWith("+") && !line.startsWith("-") && !line.startsWith("@"))}
          color={line.startsWith("+") ? "green" : line.startsWith("-") ? "red" : line.startsWith("@@") ? "cyan" : undefined}
          wrap="truncate-end"
        >
          {line}
        </Text>
      ))}
    </Box>
  );
}

function ApprovalView({ request, height }: { request: PermissionRequest; height: number }): React.ReactElement {
  const lines = approvalText(request.summary, Math.max(1, height - 3)).split("\n");
  return (
    <Box borderStyle="round" borderColor="yellow" paddingX={1} height={height} flexDirection="column" overflow="hidden">
      <Text color="yellow" wrap="truncate-end">? {request.tool} · approval required</Text>
      {lines.map((line, index) => (
        <Text
          key={index}
          color={line.startsWith("+") ? "green" : line.startsWith("-") ? "red" : line.startsWith("@@") ? "cyan" : undefined}
          wrap="truncate-end"
        >
          {line}
        </Text>
      ))}
    </Box>
  );
}

function addUsage(previous: Usage | null, usage: Usage): Usage {
  if (!previous) return usage;
  return {
    promptTokens: previous.promptTokens + usage.promptTokens,
    completionTokens: previous.completionTokens + usage.completionTokens,
    totalTokens: previous.totalTokens + usage.totalTokens,
  };
}
