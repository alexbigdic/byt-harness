import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { SessionStore, type LoadedSession } from "./session/store.js";

/**
 * Load the stored sessions that belong to one workspace. Workspace paths are
 * compared after realpath, because a session may store the resolved path while
 * the caller passes a symlinked one (e.g. /tmp vs /private/tmp on macOS).
 */
export async function loadWorkspaceSessions(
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
