# Changelog

Notable changes are listed here; every release is also tagged in git.

## [Unreleased]

## [0.90.0] - 2026-12-31

### Added
- Durable run checkpoints for long tasks: each user turn, assistant reply and completed
  tool call is journaled under the session, and an interrupted run can resume from the
  next pending step with `byt --continue` / `byt --resume <id>` (without a prompt) or
  with the Web UI Resume run button. Completed read-only tools may be replayed; tools
  with possible side effects are never re-executed once their call was started, and the
  model is explicitly told the outcome is unknown.
- Web UI live message actions: Edit and Regenerate now appear as soon as a run finishes
  and reuse the newly seeded session without a page refresh; Stop cancels the active
  run; a model picker shows context window, per-million-token pricing and the model the
  next run will use.
- Evaluation runner `--repeat` aggregation (success rate over all attempts, mean tokens
  and time with standard deviation, plus per-run totals) and five harder tasks covering
  multi-turn requirement correction, security prompt-injection triage, secret redaction
  and an interactive terminal inventory workflow.

### Changed
- Re-ran the full model baseline three times per task with `deepseek-v4.1-flash` via
  OpenCode Go (136/138 raw attempts; 137/138 after fixing two brittle verifier checks in
  the new pricing task, whose rerun passed 3/3); results and variance are documented in
  `evals/README.md`.

## [0.89.3] - 2026-12-28

### Fixed
- Made the session pin/unpin ordering test deterministic by ensuring the rename
  timestamp is strictly newer than the compared session; Node 22 runners could perform
  both operations within one millisecond and tie-break differently.

## [0.89.2] - 2026-12-28

### Fixed
- The TUI now passes `interactive: true` to Ink explicitly. Ink disables interactive
  rendering when `CI=true` even if stdin/stdout are real TTYs, which left CI pty runs
  (and CI shells with a terminal) blank; the CLI still requires a TTY for `--tui`.

## [0.89.1] - 2026-12-28

### Fixed
- The TUI pty regression launcher now creates the pty with `openpty` + `fork` and
  makes it the child's controlling terminal (`TIOCSCTTY`), so interactive Ink rendering
  works on Linux CI as well as macOS; timeout diagnostics include the child status.

## [0.89.0] - 2026-12-28

### Added
- Web UI assets are now standalone files under `src/server/web/` (`index.html`,
  `style.css`, `app.js`); `web.ts` only assembles them with the package version, and
  the build copies assets into `dist/server/web/`.
- `pnpm test:web` runs a committed headless-Chrome CDP regression covering boot/version,
  pin/unpin ordering, code copy, `@`/`/` suggestions, edit/regenerate branches, tool
  approval diff + Allow, auto-title and session search.
- `pnpm test:tui` runs deterministic pty regression scenarios for `/help`, `/model`,
  `/exit` and the `Ctrl+P` file picker (filter + insert + exit).
- CI now runs TUI pty tests on Ubuntu, runs the browser regression after build, and adds
  a macOS Node 24 job for typecheck, tests, TUI pty, build and package smoke.

### Changed
- Refreshed the full evaluation baseline: `deepseek-v4.1-flash` via OpenCode Go with
  `-j 3` passed 41/41 tasks (2,404,916 tokens, 206.7s) on 2026-12-28, including both
  newly added long-context and cross-file refactor tasks.

## [0.88.0] - 2026-12-27

### Added
- Web UI message actions: assistant code blocks get a Copy button; loaded history lets
  you Edit any user message or Regenerate the last answer as a new session branch, with
  a visible branch banner and cancel action while editing.
- Session management: placeholder sessions auto-title from their first user message;
  sessions can be pinned in the Web UI (`★`), via `byt sessions pin|unpin`, and through
  `PATCH /api/sessions/:id` with `pinned`; pinned sessions sort first in lists and search.
- Evaluation tasks: `long-context-billing-addendum` requires reading an authoritative
  addendum at the end of a ~1 MB generated archive and fixing a multi-file billing
  pipeline; `cross-file-handler-split` requires splitting request handlers into four
  modules while preserving behavior.
- `git_change` now supports non-force `push` to a configured remote (current or explicit
  branch, optional `--set-upstream`).
- DOCX block typography: paragraphs, headings, bullets and numbered items accept
  `color`, `font_family`, `size_pt`, `spacing_before_pt`, `spacing_after_pt` and
  `line_spacing` overrides.

## [0.87.0] - 2026-12-26

### Added
- Web UI composer autocomplete: typing `@` suggests ranked workspace files from
  `GET /api/mentions?q=...`, and a leading `/` suggests custom commands from
  `GET /api/commands`. A keyboard-navigable menu supports `↑`/`↓`, `Tab`/`Enter` to
  insert, `Esc` to dismiss, and mouse clicks; suggestions are escaped text and never
  trigger a run until the prompt is submitted normally.

## [0.86.0] - 2026-12-26

### Added
- Web UI session search: a search box above the session list queries
  `GET /api/sessions/search?q=...` (workspace-scoped BM25 over saved messages) and
  shows matching titles, relative times and highlighted-message snippets; clicking a
  result opens that session, while clearing the box restores the normal list.
- TUI file picker: press `Ctrl+P` to open a filterable workspace file list, move with
  `↑`/`↓` or `Tab`, and press `Enter` to insert `@path` at the cursor. Opening from an
  active `@mention` completes it in place; `Esc` cancels.

## [0.85.0] - 2026-12-26

### Added
- Web UI diff review: `write_file` and `edit_file` tool calls render as color-coded
  addition/removal diffs in live runs, loaded session history and the approval prompt.
  Other tools show a compact summary instead of raw JSON arguments, and long
  `write_file`/batch edit diffs are truncated for readability.

## [0.84.1] - 2026-12-23

### Fixed
- A flaky session-prefix test used a fixed slice of the timestamp, which can differ when
  two sessions are created across an hour boundary; it now uses the real common prefix.

## [0.84.0] - 2026-12-23

### Added
- `--jsonl` event stream for scripting: one JSON object per line (start, agent events,
  done) plus a final summary with usage and cost.

## [0.83.2] - 2026-12-23

### Fixed
- Version metadata matches the `v0.83.2` tag, and the documentation test's subcommand
  allowlist includes `hooks`.

## [0.83.1] - 2026-12-23

### Fixed
- `byt hooks` is now listed in `--help` (caught by the documentation test).

## [0.83.0] - 2026-12-23

### Added
- Tool hooks: `preToolUse`/`postToolUse` shell commands from `~/.byt-harness/hooks.json`
  (workspace `.byt/hooks.json` requires `--allow-workspace-hooks`), with a tool-name
  matcher, tool/result environment variables, sandboxed execution and exit-code-2 blocking.
- `byt hooks` to list configured hooks.
- Web UI model override and cost display, and per-run `model` overrides on `/api/run`.

## [0.82.0] - 2026-12-22

### Added
- The web UI run endpoint now expands custom commands and `@file` mentions, matching
  the one-shot, chat and TUI interfaces.

## [0.81.0] - 2026-12-22

### Added
- Skills management in the TUI (`/skills`) and the web UI (Skills panel with draft
  preview, approve and reject), backed by `/api/skills` endpoints.
- Automatic post-run skill learning: repeated successful workflows are scored for
  confidence and drafted/approved once they pass the configurable threshold
  (`--no-auto-learn` or `BYT_SKILL_AUTO_LEARN=false` disables it).

## [0.80.0] - 2026-12-22

### Added
- Optional cost display: per-model pricing from config or `BYT_PRICING`, shown in
  `--json` (`cost`), chat and the TUI status bar.

## [0.79.0] - 2026-12-22

### Added
- `@` file completion in the TUI: a fuzzy candidate list and Tab completion backed by
  a bounded workspace listing.

## [0.78.0] - 2026-12-22

### Added
- Fork a session from the web UI (`POST /api/sessions/:id/fork`, ⑂ button).

## [0.77.0] - 2026-12-22

### Added
- `/model` in chat and TUI to show or switch the model for later turns
  (`Harness.setModel`).

## [0.76.0] - 2026-12-22

### Added
- `@path` file references are inlined as context in one-shot, chat and TUI prompts
  (workspace-jailed, 10 files / 100 KB per prompt).

## [0.75.0] - 2026-12-22

### Added
- English `README.md` with the detailed Chinese guide kept as `README.zh-CN.md`.
- `CHANGELOG.md`, `CONTRIBUTING.md` and `SECURITY.md`.
- A documentation test that keeps README commands, relative links and the changelog in sync.

## [0.74.0] - 2026-12-21

### Added
- Custom prompt commands from `.byt/commands/*.md` and `~/.byt-harness/commands/*.md`
  with `$ARGUMENTS` / `$1`…`$9`, usable in one-shot, chat and TUI modes; `byt commands` lists them.

## [0.73.0] - 2026-12-21

### Added
- Session branching: `byt sessions fork <id> [--title] [--at N]`, and `/fork` in chat and TUI.

## [0.72.0] - 2026-12-21

### Added
- Full-text session search: `byt sessions search <query>` (BM25 over transcripts,
  best matching line, workspace filter, `--json`).

## [0.71.0] - 2026-12-21

### Added
- Undoable file checkpoints: `write_file`/`edit_file` back up originals, and
  `byt undo` (`--list`, `--id`, `--yes`, `--json`), plus `/undo`, restores them.

## [0.70.3] - 2026-12-21

### Fixed
- Approval timeouts now fire even when nothing else keeps the event loop alive.

## [0.70.2] - 2026-12-21

### Added
- A manual/release-triggered npm trusted-publishing workflow with version guards.

## [0.70.1] - 2026-12-21

### Added
- First npm publication of the package.

## [0.70.0] - 2026-12-21

### Added
- Data-migration evaluation task.

## [0.69.0] - 2026-12-21

### Added
- Role-aware multi-agent orchestration: `agents` with parallel or pipeline strategies.

## [0.68.0] - 2026-12-21

### Added
- Office themes: DOCX fonts, headers, footers, page numbers and cover pages;
  PPTX fonts and title colors.

## [0.67.0] - 2026-12-21

### Added
- `byt acp`: an Agent Client Protocol server for editors.

## [0.66.0] - 2026-12-21

### Added
- Hybrid vector retrieval for memory and workspace search, with pluggable embeddings.

## [0.65.0] - 2026-12-21

### Added
- Browser approval flow for gated tool calls in the web UI.

## [0.64.0] - 2026-12-21

### Added
- DOCX page setup (margins, orientation, size) and image alignment.

Earlier releases: see `git log --oneline --decorate` (the project history is fully tagged).
