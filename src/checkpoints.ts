import { randomBytes } from "node:crypto";
import { copyFile, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

export interface CheckpointEntry {
  /** Absolute path of the file that was (or will be) changed. */
  path: string;
  existed: boolean;
  /** Backup file name under the checkpoint's files/ directory. */
  backup?: string;
  /** Reason the file could not be backed up (undo will report it). */
  skipped?: string;
}

export interface CheckpointMeta {
  id: string;
  label: string;
  workspace: string;
  createdAt: string;
  entries: CheckpointEntry[];
  undoneAt?: string;
}

export interface UndoResult {
  id: string;
  label: string;
  restored: string[];
  removed: string[];
  skipped: Array<{ path: string; reason: string }>;
}

const MAX_BACKUP_BYTES = 20 * 1024 * 1024;
const MAX_CHECKPOINTS = 100;
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/;

export function defaultCheckpointsDir(
  env: NodeJS.ProcessEnv = process.env,
  home = homedir(),
): string {
  const configured = env.BYT_CHECKPOINTS_DIR?.trim();
  return configured ? configured : join(home, ".byt-harness", "checkpoints");
}

/**
 * File snapshots taken before modifying tools run, so a bad edit can be
 * reverted with `byt undo` (or /undo in chat/TUI).
 */
export class CheckpointStore {
  constructor(readonly root: string = defaultCheckpointsDir()) {}

  /** Start a checkpoint for one tool call. Nothing is written until capture(). */
  async begin(label: string, workspace = process.cwd()): Promise<CheckpointSession> {
    return new CheckpointSession(this, label, workspace);
  }

  dir(id: string): string {
    if (!ID_PATTERN.test(id)) throw new Error(`invalid checkpoint id: ${id}`);
    return join(this.root, id);
  }

  /** Checkpoints newest first, skipping incomplete or corrupt ones. */
  async list(): Promise<CheckpointMeta[]> {
    let entries;
    try {
      entries = await readdir(this.root, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    const metas: CheckpointMeta[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !ID_PATTERN.test(entry.name)) continue;
      try {
        const meta = JSON.parse(
          await readFile(join(this.root, entry.name, "meta.json"), "utf8"),
        ) as CheckpointMeta;
        if (meta.id === entry.name && !meta.undoneAt) metas.push(meta);
      } catch {
        // Ignore partially written checkpoints.
      }
    }
    return metas.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
  }

  /** Resolve an exact id or a unique prefix. */
  async resolve(prefix: string): Promise<CheckpointMeta> {
    const value = prefix.trim();
    const metas = await this.list();
    const exact = metas.find((meta) => meta.id === value);
    if (exact) return exact;
    const matches = metas.filter((meta) => meta.id.includes(value));
    if (matches.length === 0) throw new Error(`checkpoint not found: ${prefix}`);
    if (matches.length > 1) {
      throw new Error(`ambiguous checkpoint "${prefix}": ${matches.map((meta) => meta.id).join(", ")}`);
    }
    return matches[0]!;
  }

  /** Restore the newest (or selected) checkpoint and mark it undone. */
  async undo(idPrefix?: string): Promise<UndoResult> {
    const meta = idPrefix ? await this.resolve(idPrefix) : (await this.list())[0];
    if (!meta) throw new Error("no checkpoints to undo");
    const workspace = meta.workspace;
    const restored: string[] = [];
    const removed: string[] = [];
    const skipped: Array<{ path: string; reason: string }> = [];
    const failures: string[] = [];

    for (const entry of meta.entries) {
      if (entry.skipped) {
        skipped.push({ path: entry.path, reason: entry.skipped });
        continue;
      }
      if (!isInside(workspace, entry.path)) {
        skipped.push({ path: entry.path, reason: "outside the original workspace" });
        continue;
      }
      try {
        if (entry.existed) {
          if (!entry.backup) throw new Error("missing backup");
          const backup = await readFile(join(this.dir(meta.id), "files", entry.backup));
          await mkdir(dirname(entry.path), { recursive: true });
          await writeFile(entry.path, backup);
          restored.push(entry.path);
        } else {
          await rm(entry.path, { force: true });
          removed.push(entry.path);
        }
      } catch (error) {
        failures.push(`${entry.path}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    if (failures.length > 0) {
      throw new Error(`undo partially failed: ${failures.join("; ")}`);
    }
    const updated: CheckpointMeta = { ...meta, undoneAt: new Date().toISOString() };
    await writeFile(join(this.dir(meta.id), "meta.json"), `${JSON.stringify(updated, null, 2)}\n`, "utf8");
    return { id: meta.id, label: meta.label, restored, removed, skipped };
  }

  /** Drop the oldest checkpoints beyond the retention limit. */
  async prune(max = MAX_CHECKPOINTS): Promise<void> {
    for (const meta of (await this.listAll()).slice(max)) {
      await rm(this.dir(meta.id), { recursive: true, force: true }).catch(() => {});
    }
  }

  private async listAll(): Promise<CheckpointMeta[]> {
    const active = await this.list();
    const undone: CheckpointMeta[] = [];
    let entries;
    try {
      entries = await readdir(this.root, { withFileTypes: true });
    } catch {
      return active;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || !ID_PATTERN.test(entry.name)) continue;
      try {
        const meta = JSON.parse(
          await readFile(join(this.root, entry.name, "meta.json"), "utf8"),
        ) as CheckpointMeta;
        if (meta.id === entry.name && meta.undoneAt) undone.push(meta);
      } catch {
        // Ignore.
      }
    }
    return [...active, ...undone].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
}

/** One in-flight checkpoint; capture() may be called several times. */
export class CheckpointSession {
  readonly id: string;
  private readonly entries = new Map<string, CheckpointEntry>();
  private committed = false;

  constructor(
    private readonly store: CheckpointStore,
    readonly label: string,
    readonly workspace: string,
  ) {
    const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
    this.id = `${stamp}-${randomBytes(3).toString("hex")}`;
  }

  /** Back up one file before it is modified. Safe to call repeatedly. */
  async capture(path: string): Promise<void> {
    const abs = resolve(path);
    if (this.entries.has(abs)) return;
    const info = await stat(abs).catch(() => null);
    if (info === null) {
      this.entries.set(abs, { path: abs, existed: false });
      return;
    }
    if (!info.isFile()) {
      this.entries.set(abs, { path: abs, existed: true, skipped: "not a regular file" });
      return;
    }
    if (info.size > MAX_BACKUP_BYTES) {
      this.entries.set(abs, { path: abs, existed: true, skipped: "too large to back up" });
      return;
    }
    const backup = `${this.entries.size + 1}.bak`;
    const target = join(this.store.dir(this.id), "files", backup);
    await mkdir(dirname(target), { recursive: true });
    await copyFile(abs, target);
    this.entries.set(abs, { path: abs, existed: true, backup });
  }

  /** Persist the checkpoint; empty checkpoints are discarded. */
  async commit(): Promise<CheckpointMeta | undefined> {
    if (this.committed) throw new Error("checkpoint already committed");
    this.committed = true;
    if (this.entries.size === 0) return undefined;
    const meta: CheckpointMeta = {
      id: this.id,
      label: this.label,
      workspace: this.workspace,
      createdAt: new Date().toISOString(),
      entries: [...this.entries.values()],
    };
    const dir = this.store.dir(this.id);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "meta.json"), `${JSON.stringify(meta, null, 2)}\n`, "utf8");
    await this.store.prune();
    return meta;
  }
}

function isInside(root: string, candidate: string): boolean {
  const rel = relative(resolve(root), resolve(candidate));
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel) && !rel.split(sep).includes("..");
}
