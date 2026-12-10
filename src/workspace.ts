import { realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";

export class WorkspaceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkspaceError";
  }
}

/**
 * Resolves tool paths against a workspace root and prevents lexical or
 * symlink-based escapes.
 */
export class Workspace {
  readonly root: string;

  constructor(root: string) {
    let real: string;
    try {
      real = realpathSync(resolve(root));
    } catch {
      throw new WorkspaceError(`Workspace does not exist: ${root}`);
    }
    if (!statSync(real).isDirectory()) {
      throw new WorkspaceError(`Workspace is not a directory: ${root}`);
    }
    this.root = real;
  }

  resolve(input: string): string {
    if (input.includes("\0")) throw new WorkspaceError("Path contains a NUL byte");
    const candidate = isAbsolute(input) ? resolve(input) : resolve(this.root, input);
    if (!isInside(this.root, candidate)) {
      throw new WorkspaceError(`Path escapes workspace: ${input}`);
    }
    const existing = nearestExisting(candidate);
    const realExisting = realpathSync(existing);
    if (!isInside(this.root, realExisting)) {
      throw new WorkspaceError(`Path escapes workspace through a symlink: ${input}`);
    }
    return candidate;
  }

  relative(absolute: string): string {
    const rel = relative(this.root, absolute);
    return rel === "" ? "." : rel;
  }
}

function nearestExisting(path: string): string {
  let current = path;
  for (;;) {
    try {
      statSync(current);
      return current;
    } catch {
      const parent = resolve(current, "..");
      if (parent === current) return current;
      current = parent;
    }
  }
}

function isInside(root: string, candidate: string): boolean {
  if (root === sep) return candidate.startsWith(sep);
  return candidate === root || candidate.startsWith(root + sep);
}
