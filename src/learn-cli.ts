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
import { approveDraft, writeGeneratedDraft } from "./skills-drafts.js";
import { Workspace, WorkspaceError } from "./workspace.js";

export const DEFAULT_AUTO_APPROVE_THRESHOLD = 0.7;

export interface LearnArgs {
  workspace: string;
  minRuns: number;
  maxCandidates: number;
  maxDrafts: number;
  dryRun: boolean;
  json: boolean;
  autoApprove?: number;
  noAutoApprove: boolean;
  model?: string;
  baseUrl?: string;
  apiKey?: string;
}

/**
 * The threshold used to auto-approve a generated draft, or undefined when
 * auto-approval is disabled. CLI flag > environment > config file > default.
 */
export function resolveAutoApproveThreshold(
  args: Pick<LearnArgs, "autoApprove" | "noAutoApprove">,
  env: NodeJS.ProcessEnv = process.env,
  configValue?: number,
): number | undefined {
  if (args.noAutoApprove) return undefined;
  if (args.autoApprove !== undefined) return args.autoApprove;
  const fromEnv = env.BYT_SKILL_AUTO_APPROVE?.trim();
  if (fromEnv) {
    const parsed = Number(fromEnv);
    if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 1) return parsed;
  }
  return configValue ?? DEFAULT_AUTO_APPROVE_THRESHOLD;
}

export function parseLearnArgs(argv: string[]): LearnArgs | { help: true } | { error: string } {
  const args: LearnArgs = {
    workspace: process.cwd(),
    minRuns: 2,
    maxCandidates: 20,
    maxDrafts: 3,
    dryRun: false,
    json: false,
    noAutoApprove: false,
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
    } else if (arg === "--auto-approve") {
      const next = value();
      const parsed = next === undefined ? Number.NaN : Number(next);
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
        return { error: "--auto-approve must be a number between 0 and 1" };
      }
      args.autoApprove = parsed;
    } else if (arg === "--no-auto-approve") args.noAutoApprove = true;
    else if (arg === "--dry-run") args.dryRun = true;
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
  confidence: number;
}): string {
  return `${candidate.key}  (${candidate.sessions.length} sessions, confidence ${candidate.confidence.toFixed(2)})`;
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
        "  --auto-approve <n>   Auto-approve drafts with confidence >= n (0-1)",
        `                       (default ${DEFAULT_AUTO_APPROVE_THRESHOLD}; env BYT_SKILL_AUTO_APPROVE)`,
        "  --no-auto-approve    Keep every generated draft for manual review",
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
    let previewThreshold: number | undefined;
    try {
      previewThreshold = resolveAutoApproveThreshold(
        parsed,
        process.env,
        loadConfig({}).skillAutoApproveThreshold,
      );
    } catch {
      previewThreshold = resolveAutoApproveThreshold(parsed, process.env);
    }
    if (parsed.json) {
      process.stdout.write(
        `${JSON.stringify(
          {
            workspace: workspace.root,
            considered: analysis.considered,
            successful: analysis.successful,
            autoApproveThreshold: previewThreshold ?? null,
            candidates: analysis.candidates.map((candidate) => ({
              sequence: candidate.toolSequence,
              sessions: candidate.sessions.map((session) => session.meta.id),
              confidence: candidate.confidence,
              wouldAutoApprove:
                previewThreshold !== undefined && candidate.confidence >= previewThreshold,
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
        `Candidates (${analysis.considered} sessions, ${analysis.successful} successful` +
          (previewThreshold !== undefined
            ? `, auto-approve at confidence >= ${previewThreshold.toFixed(2)}`
            : ", auto-approve disabled") +
          "):\n",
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
  const autoApproveThreshold = resolveAutoApproveThreshold(
    parsed,
    process.env,
    config.skillAutoApproveThreshold,
  );
  const drafts: Array<{
    name: string;
    path: string;
    activePath?: string;
    sequence: string[];
    sessions: string[];
    confidence: number;
    autoApproved: boolean;
  }> = [];
  for (const candidate of analysis.candidates.slice(0, parsed.maxDrafts)) {
    try {
      const generated = await generateSkillDraft({
        candidate,
        provider,
        model: config.model,
      });
      const saved = await writeGeneratedDraft(workspace.root, generated.raw, generated.skill.name);
      let activePath: string | undefined;
      if (autoApproveThreshold !== undefined && candidate.confidence >= autoApproveThreshold) {
        try {
          activePath = (await approveDraft(workspace.root, generated.skill.name)).dir;
        } catch (error) {
          process.stderr.write(
            `byt: could not auto-approve ${generated.skill.name}: ${
              error instanceof Error ? error.message : String(error)
            }\n`,
          );
        }
      }
      drafts.push({
        name: generated.skill.name,
        path: saved.path,
        ...(activePath === undefined ? {} : { activePath }),
        sequence: candidate.toolSequence,
        sessions: candidate.sessions.map((session) => session.meta.id),
        confidence: candidate.confidence,
        autoApproved: activePath !== undefined,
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
    process.stdout.write(
      `${JSON.stringify(
        {
          workspace: workspace.root,
          autoApproveThreshold: autoApproveThreshold ?? null,
          drafts,
        },
        null,
        2,
      )}\n`,
    );
  } else if (drafts.length === 0) {
    process.stdout.write("No drafts were created.\n");
  } else {
    process.stdout.write(`Created ${drafts.length} draft(s):\n`);
    for (const draft of drafts) {
      const state = draft.autoApproved
        ? `auto-approved → ${draft.activePath}`
        : "needs review";
      process.stdout.write(`  ${draft.path} (confidence ${draft.confidence.toFixed(2)}, ${state})\n`);
    }
    const approved = drafts.filter((draft) => draft.autoApproved).length;
    if (approved > 0) {
      process.stdout.write(
        `Auto-approved ${approved} skill(s) at confidence >= ${autoApproveThreshold?.toFixed(2)}.\n`,
      );
    }
    if (approved < drafts.length) process.stdout.write("Review the rest with: byt skills drafts\n");
  }
  return drafts.length > 0 ? 0 : 1;
}
