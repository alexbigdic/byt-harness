# byt-harness

A model-agnostic **agent harness**: the runtime between a model and the tools,
context, permissions and sessions it needs to do real work. It ships as a CLI,
a full-screen TUI, a local web UI, an MCP client *and* server, an editor (ACP)
server, and an embeddable TypeScript library.

[中文说明](./README.zh-CN.md) · [Roadmap](./PLAN.md) · [Changelog](./CHANGELOG.md)

## Highlights

- **Works everywhere**: one runtime for the terminal, a browser, editors and other agents.
- **Office documents are first-class**: read and write DOCX, XLSX, PPTX and PDF text,
  with charts, images, hyperlinks, formulas, merged cells and frozen panes.
- **Safe by default**: permission modes, a workspace jail, an OS sandbox and a command denylist.
- **Local-first**: sessions, memory, skills and checkpoints live on your machine.
- **Model-agnostic**: any OpenAI-compatible endpoint, plus a native Anthropic adapter.
- **Self-testing**: 46 evaluation tasks and 360 unit/integration tests.

## Requirements

- Node.js 22.6 or newer (24 recommended)
- pnpm 11 (development)

## Install

```bash
npm install -g byt-harness     # published package
# or, from source:
git clone https://github.com/alexbigdic/byt-harness.git
cd byt-harness && pnpm install && pnpm build
```

## Quick start

```bash
byt init --base-url https://api.openai.com/v1 --model gpt-4o-mini
export BYT_API_KEY=sk-...
byt doctor                      # checks node, config, key, workspace, sandbox
byt "fix the failing test and rerun it"
```

Run without a prompt in a terminal to start an interactive chat, or `byt --tui`
for the full-screen interface. Inside chat or TUI, `/model` shows the current model and
`/model <name>` switches it for subsequent turns.

If a run is interrupted (Ctrl+C, Stop in the Web UI, or a lost client), the next pending
step and completed tool calls stay saved in the session. `byt --continue` (or
`byt --resume <id>`) without a prompt resumes the interrupted run without adding a new
user turn: read-only tools may be re-run, while tools that can cause side effects are
never replayed after their call was started—the model receives "interrupted, outcome
unknown" for them instead. With a prompt, `--continue` / `--resume` keeps the existing
behavior of continuing the session as a new turn. The Web UI shows a Resume run button
for interrupted sessions.

Reference files inline with `@path` (one-shot, chat, TUI and the web UI; in the TUI type
`@` and press Tab to complete from the workspace, or press `Ctrl+P` for a filterable
file picker that inserts `@path` with Enter):

```bash
byt "explain @src/agent/loop.ts and @src/harness.ts"
```
Unknown paths are left untouched (emails like `user@example.com` are safe), paths outside the
workspace are refused, and up to 10 files / 100 KB are inlined per prompt.

## Entry points

| Command | What it does |
|---|---|
| `byt [options] <prompt>` | One-shot run (`-p` plain text, `--json` final result, `--jsonl` event stream) |
| `byt` | Interactive chat when stdin is a TTY |
| `byt --tui` | Full-screen terminal UI |
| `byt serve` | Local HTTP API + web UI (`http://127.0.0.1:8787`) |
| `byt mcp-serve` | Expose this workspace's tools to other agents over MCP stdio |
| `byt acp` | Agent Client Protocol server for editors (e.g. Zed) |
| `byt eval` | Run evaluation tasks |
| `byt sessions` | List, search, fork, rename or delete sessions |
| `byt export` | Export a session to Markdown |
| `byt memory` | Manage long-term memory |
| `byt skills` / `byt learn` | List/approve skills, or draft skills from repeated workflows |
| `byt commands` | List custom prompt commands |
| `byt undo` | Revert the last file-changing tool call |
| `byt doctor` / `byt init` | Diagnose the environment / write a config |

### Scripting with `--jsonl`

`--jsonl` prints one JSON object per line: a `start` record, every agent event
(`text_delta`, `tool_start`, `tool_result`, `usage`, …), a `done` record and a final
`summary` with `ok`, `session`, `turns`, `usage`, `cost` and `error`. It implies print mode
and pairs well with `jq`:

```bash
byt --jsonl "fix the failing test" | jq -r 'select(.type=="text_delta") | .text'
```

## Providers

```bash
# Any OpenAI-compatible endpoint
byt --base-url http://127.0.0.1:8080/v1 --model local "hi"

# Native Anthropic Messages API
ANTHROPIC_API_KEY=... byt --provider anthropic --model claude-sonnet-4-5 "hi"
```

Configuration precedence: CLI flags > environment > `~/.byt-harness/config.json` > defaults.
Useful variables: `BYT_API_KEY`, `BYT_BASE_URL`, `BYT_MODEL`, `BYT_PROVIDER`,
`BYT_CONTEXT_WINDOW`, `BYT_SESSIONS_DIR`, `BYT_MEMORY_PATH`, `BYT_CHECKPOINTS_DIR`.

Cost display is opt-in: provide per-model prices (USD per 1M tokens) in `~/.byt-harness/config.json`
as `"pricing": {"model": {"input": 3, "output": 15}}` or in `BYT_PRICING` (same JSON).
`--json` then reports `cost`, and chat/TUI show it next to token usage.

## Built-in tools

Reading: `read_file` (text, DOCX/XLSX/PPTX/PDF, sheet selection, large files),
`list_dir`, `glob`, `grep` (Office/PDF text, big files, all worksheets).
Writing: `write_file`, `edit_file` (atomic batches, CRLF-aware), `write_docx`,
`write_xlsx`, `write_pptx`.
`write_docx` supports page setup, headers/footers/page numbers, covers, images,
hyperlinks, alignment, theme fonts/colors and per-block `color`, `font_family`, `size_pt`,
`spacing_before_pt`, `spacing_after_pt` and `line_spacing` typography overrides.
Execution and orchestration: `run_command` (sandboxed), `subagent` (parallel or
role-based pipelines), `todo_write`, `use_skill`, `read_tool_output`.
Web and repo: `fetch_url` (SSRF-guarded), `web_search`, `git_info`, `git_change`, `lsp`.
`git_change` can stage, commit, or push the current/explicit branch to a configured
remote (never force-pushes; approval-gated like other writes).
Memory: `memory_save`, `memory_search`, `memory_forget`.
Search across the workspace: `workspace_search`.

## Permissions and sandbox

Modes: `read-only`, `plan`, `ask` (default), `allowlist`, `yolo`.

- Paths are resolved against the workspace root and cannot escape it (including symlinks).
- `run_command` uses macOS seatbelt or Linux bubblewrap when available: no network,
  writes limited to the workspace, sensitive home directories denied.
- Dangerous commands (privilege escalation, disk formatting, download-and-execute, …)
  are refused, and the harness API key is not passed to child processes.
- `byt serve --ask` routes each approval to the browser; `--token` protects the API.
- The web UI renders `write_file`/`edit_file` calls as color-coded diffs in live runs,
  loaded session history and approval prompts.
- The web UI session search box queries saved message content and shows matching snippets;
  clicking a result opens the session.
- The web composer suggests ranked workspace files after `@` and custom commands after a
  leading `/`; `↑`/`↓` select, `Tab`/`Enter` insert, `Esc` dismisses, and clicking works too.
- Assistant code blocks have a Copy button. Loaded history offers Edit on user messages
  and Regenerate on the last answer; both create a new branch instead of altering the
  original. Sidebar stars pin sessions, and placeholder sessions auto-title from their
  first user message.

## Hooks

Shell commands can run before and after tool calls. Configure them in
`~/.byt-harness/hooks.json`; workspace `.byt/hooks.json` is only trusted with
`--allow-workspace-hooks`:

```json
{
  "preToolUse":  [{ "matcher": "run_command", "command": "check-command.sh" }],
  "postToolUse": [{ "matcher": "write_*", "command": "format-changed.sh" }]
}
```

Matchers are globs over tool names (`*`, `write_*`, `a?c`). Hooks receive
`BYT_HOOK_EVENT`, `BYT_TOOL_NAME`, `BYT_TOOL_INPUT`, `BYT_TOOL_RESULT` (post only),
`BYT_TOOL_OK`, `BYT_WORKSPACE` and `BYT_SESSION_ID`, and run inside the command sandbox.
A `preToolUse` hook exiting with code 2 blocks the call; other non-zero codes only log.
`byt hooks` lists what is configured.

## Sessions, undo and export

```bash
byt --continue "keep going"        # latest session for this workspace
byt --resume 071915-2bfe15 "go"    # full id or unique short id
byt sessions search "rollback"    # full-text search over past sessions
byt sessions fork <id> --title "branch A" --at 2   # also ⑂ in the web UI
byt sessions pin <id>             # also ★ in the web UI; unpin to undo
byt export --latest --output recap.md
byt undo                          # revert the last file-changing tool call
```

Sessions are JSONL transcripts under `~/.byt-harness/sessions`; checkpoints for undo
live under `~/.byt-harness/checkpoints`.

## Skills and custom commands

- **Skills**: `.byt/skills/<name>/SKILL.md` (workspace) or `~/.byt-harness/skills`.
  Only names and descriptions go into the system prompt; the model calls
  `use_skill(name)` to load the body.
  Manage them with `byt skills list|drafts|diff|approve|reject`, from the TUI
  (`/skills [approve|reject|show] <name>`) or from the web UI's Skills panel.
  After each successful run the harness also learns automatically: repeated workflows get a
  confidence score, and drafts at or above the threshold are approved. Configure it with
  `skillAutoApproveThreshold` (default 0.7), `BYT_SKILL_AUTO_APPROVE`, or `--auto-approve` for
  `byt learn`; disable post-run learning with `--no-auto-learn` or `BYT_SKILL_AUTO_LEARN=false`.
- **Commands**: `.byt/commands/<name>.md` defines `/<name> args` prompts with
  `$ARGUMENTS` or `$1`…`$9`.

## Memory and workspace search

Long-term memory is a local JSONL file with hybrid BM25 + vector ranking
(character n-gram hashed embeddings by default; set `BYT_EMBEDDINGS_BASE_URL` and
`BYT_EMBEDDINGS_MODEL` to use an OpenAI-compatible embeddings endpoint).
`workspace_search` ranks chunks of workspace files with path and heading signals.

## MCP

```bash
# Use external MCP tools
byt --mcp 'files=npx -y @modelcontextprotocol/server-filesystem .' "summarize the docs"

# Expose byt's tools as an MCP server
byt mcp-serve --read-only -C .
```

## Library

```ts
import { Harness, OpenAIProvider } from "byt-harness";

const harness = new Harness({
  provider: new OpenAIProvider({ baseUrl: "https://api.openai.com/v1", apiKey: process.env.BYT_API_KEY }),
  model: "gpt-4o-mini",
  workspace: process.cwd(),
  permission: { mode: "yolo" },
});

const result = await harness.run("fix the failing test");
console.log(result.ok, result.text, result.usage);

for await (const event of harness.stream("explain this repo")) {
  if (event.type === "text_delta") process.stdout.write(event.text);
}
```

## Development

```bash
pnpm install
pnpm typecheck
pnpm test          # 360 tests
pnpm build
pnpm pack:smoke    # package, install in a temp dir, verify bin/import/MCP
pnpm test:web      # headless Chrome CDP regression (requires Chrome/Chromium)
pnpm test:tui      # deterministic TUI pty regression
```

Evaluation tasks live in `evals/tasks`; `byt eval --list` shows them and
`byt eval -j 3` runs them in parallel. The latest full regression (2026-12-31,
`deepseek-v4.1-flash` via OpenCode Go, `-j 3`, `--repeat 3`) ran 46 tasks × 3 =
138 attempts: **136/138 passed (98.55%)**, averaging 64,836 ± 35,060 tokens and
17.1 ± 12.3s per attempt (8,947,389 tokens total; 803.4s across the three runs).
One miss was traced to two verifier false negatives on the pricing task (a line-wrapped
README and a test file using equivalent basis-point literals instead of the exact
number `1250`); after fixing the verifier that task reran **3/3**, leaving
`long-context-billing-addendum` at 2/3 as the only genuine miss—**137/138 (99.28%)**
on the corrected suite.

## Security

See [SECURITY.md](./SECURITY.md). The sandbox is defence in depth, not a guarantee:
do not run untrusted code with `--yolo`.

## License

MIT
