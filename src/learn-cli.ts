import { randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
import {
  ConfigError,
  loadConfig,
  requireApiKeyForRemote,
  type ConfigOverrides,
} from "./config.js";
import { OpenAIProvider, openCodeSessionHeaders } from "./providers/openai.js";
import { SessionStore, type LoadedSession } from "./session/store.js";
import { analyzeSessions } from "./skills-learning.js";
import { generateSkillDraft } from "./skills-draft-generator.js";
import { writeGeneratedDraft } from "./skills-drafts.js";
import { Workspace, WorkspaceError } from "./workspace.js";

interface LearnArgs {
  workspace: string;
  minRuns: number;
  maxCandidates: number;
  maxDrafts: number;
  dryRun: boolean;
  json: boolean;
  model?: string;
  baseUrl?: string;
  apiKey?: string;
}

function parseLearnArgs(argv: string[]): LearnArgs | { help: true } | { error: string } {
  const args: LearnArgs = {
    workspace: process.cwd(),
    minRuns: 2,
    maxCandidates: 20,
    maxDrafts: 3,
    dryRun: false,
    json: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    const value = (): string | undefined => argv[++index];
    if (arg === "-h" || arg === "--help") return { help: true };
    else if (arg === "-C" || arg === "--workspace") {
      const next = value();
      if (!next) return { error: `${arg} requires a directory` };
      args.workspace = resolve(next);
    } else if (arg === "--min-runs") {
      const next = value();
      if (!next || !/^\d+$/.test(next) || Number(next) < 2) return { error: "--min-runs must be >= 2" };
      args.minRuns = Number(next);
    } else if (arg === "--max-candidates") {
      const next = value();
      if (!next || !/^\d+$/.test(next) || Number(next) < 1) return { error: "--max-candidates must be >= 1" };
      args.maxCandidates = Number(next);
    } else if (arg === "--max-drafts") {
      const next = value();
      if (!next || !/^\d+$/.test(next) || Number(next) < 1) return { error: "--max-drafts must be >= 1" };
      args.maxDrafts = Number(next);
    } else if (arg === "--dry-run") args.dryRun = true;
    else if (arg === "--json") args.json = true;
    else if (arg === "--model") {
      const next = value();
      if (!next) return { error: "--model requires a value" };
      args.model = next;
    } else if (arg === "--base-url") {
      const next = value();
      if (!next) return { error: "--base-url requires a value" };
      args.baseUrl = next;
    } else if (arg === "--api-key") {
      const next = value();
      if (!next) return { error: "--api-key requires a value" };
      args.apiKey = next;
    } else {
      return { error: `unknown learn option: ${arg}` };
    }
  }
  return args;
}

async function loadWorkspaceSessions(
  workspace: string,
  store: SessionStore,
): Promise<{ sessions: LoadedSession[]; warnings: string[] }> {
  const warnings: string[] = [];
  const metas = await store.list();
  const target = await realpath(workspace).catch(() => resolve(workspace));
  const sessions: LoadedSession[] = [];
  for (const meta of metas) {
    const sessionWorkspace = await realpath(meta.workspace).catch(() => resolve(meta.workspace));
    if (sessionWorkspace !== target) continue;
    try {
      sessions.push(await store.load(meta.id));
    } catch (error) {
      warnings.push(`${meta.id}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { sessions, warnings };
}

function candidateLine(candidate: {
  key: string;
  sessions: unknown[];
}): string {
  return `${candidate.key}  (${candidate.sessions.length} sessions)`;
}

export async function learnMain(argv: string[]): Promise<number> {
  const parsed = parseLearnArgs(argv);
  if ("help" in parsed) {
    process.stdout.write(
      [
        "Usage: byt learn [-C <dir>] [options]",
        "",
        "Find repeated successful tool sequences and generate skill drafts.",
        "Drafts are written to .byt/skills/.drafts and are never active automatically.",
        "",
        "Options:",
        "  --min-runs <n>       Successful sessions required (default 2)",
        "  --max-candidates <n> Candidate groups to analyze (default 20)",
        "  --max-drafts <n>     Drafts to generate per run (default 3)",
        "  --dry-run            List candidates without calling a model",
        "  --json               Machine-readable output",
        "  --model <name>       Override config model",
        "  --base-url <url>     Override provider URL",
        "  --api-key <key>      Override API key (prefer BYT_API_KEY)",
      ].join("\n") + "\n",
    );
    return 0;
  }
  if ("error" in parsed) {
    process.stderr.write(`byt: ${parsed.error}\n`);
    return 2;
  }
  let workspace: Workspace;
  try {
    workspace = new Workspace(parsed.workspace);
  } catch (error) {
    if (error instanceof WorkspaceError) {
      process.stderr.write(`byt: ${error.message}\n`);
      return 2;
    }
    throw error;
  }
  const store = new SessionStore();
  const loaded = await loadWorkspaceSessions(workspace.root, store);
  const sessions = loaded.sessions;
  const analysis = analyzeSessions(sessions, {
    minRuns: parsed.minRuns,
    maxCandidates: parsed.maxCandidates,
  });
  for (const warning of [...loaded.warnings, ...analysis.warnings]) {
    process.stderr.write(`byt: learn warning: ${warning}\n`);
  }
  if (parsed.dryRun || analysis.candidates.length === 0) {
    if (parsed.json) {
      process.stdout.write(
        `${JSON.stringify(
          {
            workspace: workspace.root,
            considered: analysis.considered,
            successful: analysis.successful,
            candidates: analysis.candidates.map((candidate) => ({
              sequence: candidate.toolSequence,
              sessions: candidate.sessions.map((session) => session.meta.id),
            })),
          },
          null,
          2,
        )}\n`,
      );
    } else if (analysis.candidates.length === 0) {
      process.stdout.write(
        `No repeated successful workflow found (${analysis.considered} sessions, ${analysis.successful} successful).\n`,
      );
    } else {
      process.stdout.write(
        `Candidates (${analysis.considered} sessions, ${analysis.successful} successful):\n`,
      );
      for (const candidate of analysis.candidates.slice(0, parsed.maxCandidates)) {
        process.stdout.write(`  ${candidateLine(candidate)}\n`);
      }
    }
    return 0;
  }

  const overrides: ConfigOverrides = {};
  if (parsed.model) overrides.model = parsed.model;
  if (parsed.baseUrl) overrides.baseUrl = parsed.baseUrl;
  if (parsed.apiKey) overrides.apiKey = parsed.apiKey;
  let config;
  try {
    config = loadConfig({ overrides });
    requireApiKeyForRemote(config);
  } catch (error) {
    process.stderr.write(`byt: ${error instanceof ConfigError ? error.message : String(error)}\n`);
    return 1;
  }
  const provider = new OpenAIProvider({
    baseUrl: config.baseUrl,
    apiKey: config.apiKey,
    extraHeaders: openCodeSessionHeaders(config.baseUrl, randomUUID()),
  });
  const drafts: Array<{ name: string; path: string; sequence: string[]; sessions: string[] }> = [];
  for (const candidate of analysis.candidates.slice(0, parsed.maxDrafts)) {
    try {
      const generated = await generateSkillDraft({
        candidate,
        provider,
        model: config.model,
      });
      const saved = await writeGeneratedDraft(workspace.root, generated.raw, generated.skill.name);
      drafts.push({
        name: generated.skill.name,
        path: saved.path,
        sequence: candidate.toolSequence,
        sessions: candidate.sessions.map((session) => session.meta.id),
      });
    } catch (error) {
      process.stderr.write(
        `byt: could not draft ${candidate.toolSequence.join(">")}: ${
          error instanceof Error ? error.message : String(error)
        }\n`,
      );
    }
  }
  if (parsed.json) {
    process.stdout.write(`${JSON.stringify({ workspace: workspace.root, drafts }, null, 2)}\n`);
  } else if (drafts.length === 0) {
    process.stdout.write("No drafts were created.\n");
  } else {
    process.stdout.write(`Created ${drafts.length} draft(s):\n`);
    for (const draft of drafts) {
      process.stdout.write(`  ${draft.path}\n`);
    }
    process.stdout.write("Review with: byt skills drafts\n");
  }
  return drafts.length > 0 ? 0 : 1;
}
