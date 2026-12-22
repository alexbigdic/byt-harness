import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Provider } from "./providers/types.js";
import { SessionStore } from "./session/store.js";
import { activeSkillsRoot, approveDraft, draftsRoot, writeGeneratedDraft } from "./skills-drafts.js";
import { generateSkillDraft } from "./skills-draft-generator.js";
import { analyzeSessions } from "./skills-learning.js";
import { loadWorkspaceSessions } from "./skills-sessions.js";

export interface AutoLearnOptions {
  workspace: string;
  provider: Provider;
  model: string;
  /** 0-1: candidates must reach it to be drafted and auto-approved. */
  threshold: number;
  minRuns?: number;
  /** Maximum drafts created in one call (default 2). */
  maxNew?: number;
  signal?: AbortSignal;
  sessionStore?: SessionStore;
}

export interface AutoLearnOutcome {
  candidates: number;
  eligible: number;
  generated: Array<{ name: string; confidence: number; approved: boolean; path: string }>;
  skipped: number;
}

interface LearnedState {
  [sequence: string]: { at: string; name?: string };
}

export function learnedStatePath(workspace: string): string {
  return join(workspace, ".byt", "skills", ".learned.json");
}

async function readState(path: string): Promise<LearnedState> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path, "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as LearnedState;
  } catch {
    // Missing or corrupt state just means nothing was learned yet.
  }
  return {};
}

async function writeState(path: string, state: LearnedState): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temp = `${path}.tmp-${process.pid}`;
  await writeFile(temp, `${JSON.stringify(state, null, 2)}\n`, "utf8");
  await rename(temp, path);
}

async function pathExists(path: string): Promise<boolean> {
  const { stat } = await import("node:fs/promises");
  return stat(path).then(
    () => true,
    () => false,
  );
}

/**
 * Post-run skill learning: analyse repeated successful workflows for this
 * workspace and, for candidates at or above `threshold`, generate a draft and
 * approve it. Each tool sequence is processed at most once, recorded in
 * `.byt/skills/.learned.json`, so the model is not called again for the same
 * pattern.
 */
export async function autoLearnSkills(options: AutoLearnOptions): Promise<AutoLearnOutcome> {
  const { threshold } = options;
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1) {
    throw new Error(`threshold must be between 0 and 1, got ${threshold}`);
  }
  const store = options.sessionStore ?? new SessionStore();
  const { sessions } = await loadWorkspaceSessions(options.workspace, store);
  const analysis = analyzeSessions(sessions, {
    minRuns: options.minRuns ?? 2,
    maxCandidates: 50,
  });

  const statePath = learnedStatePath(options.workspace);
  const state = await readState(statePath);
  const eligible = analysis.candidates.filter(
    (candidate) => candidate.confidence >= threshold && state[candidate.key] === undefined,
  );

  const generated: AutoLearnOutcome["generated"] = [];
  let skipped = 0;
  const maxNew = options.maxNew ?? 2;
  for (const candidate of eligible) {
    if (generated.length >= maxNew) break;
    try {
      const draft = await generateSkillDraft({
        candidate,
        provider: options.provider,
        model: options.model,
        signal: options.signal,
      });
      const draftDir = join(draftsRoot(options.workspace), draft.skill.name);
      const activeDir = join(activeSkillsRoot(options.workspace), draft.skill.name);
      if ((await pathExists(draftDir)) || (await pathExists(activeDir))) {
        skipped += 1;
        state[candidate.key] = { at: new Date().toISOString(), name: draft.skill.name };
        continue;
      }
      const saved = await writeGeneratedDraft(options.workspace, draft.raw, draft.skill.name);
      const approved = candidate.confidence >= threshold;
      let path = saved.path;
      if (approved) path = (await approveDraft(options.workspace, draft.skill.name)).dir;
      generated.push({
        name: draft.skill.name,
        confidence: candidate.confidence,
        approved,
        path,
      });
      state[candidate.key] = { at: new Date().toISOString(), name: draft.skill.name };
    } catch {
      // A failed generation is retried on a later run; do not record it.
    }
  }

  if (Object.keys(state).length > 0) await writeState(statePath, state);
  return {
    candidates: analysis.candidates.length,
    eligible: eligible.length,
    generated,
    skipped,
  };
}
