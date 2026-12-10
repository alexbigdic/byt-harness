import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import {
  DEFAULT_BASE_URL,
  DEFAULT_MODEL,
  defaultConfigPath,
} from "./config.js";

export class InitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InitError";
  }
}

export interface InitialConfigInput {
  path?: string;
  baseUrl?: string;
  model?: string;
  apiKey?: string;
  force?: boolean;
  env?: NodeJS.ProcessEnv;
}

export interface InitialConfigResult {
  path: string;
  replaced: boolean;
}

/** Write a minimal config file with owner-only permissions. */
export async function writeInitialConfig(
  input: InitialConfigInput = {},
): Promise<InitialConfigResult> {
  const env = input.env ?? process.env;
  const path = input.path ?? defaultConfigPath(env);
  let replaced = false;
  try {
    await readFile(path, "utf8");
    if (!input.force) {
      throw new InitError(`config already exists: ${path}; pass --force to replace it`);
    }
    replaced = true;
  } catch (error) {
    if (error instanceof InitError) throw error;
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw new InitError(`cannot check ${path}: ${errorMessage(error)}`);
    }
  }

  const config: Record<string, string> = {
    baseUrl: input.baseUrl ?? env.BYT_BASE_URL ?? DEFAULT_BASE_URL,
    model: input.model ?? env.BYT_MODEL ?? DEFAULT_MODEL,
  };
  const apiKey = input.apiKey;
  if (apiKey) config.apiKey = apiKey;

  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  await chmod(path, 0o600);
  return { path, replaced };
}

export async function initMain(
  argv: string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  let baseUrl: string | undefined;
  let model: string | undefined;
  let apiKey: string | undefined;
  let force = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      process.stdout.write(
        "Usage: byt init [--base-url <url>] [--model <name>] [--api-key <key>] [--force]\n",
      );
      return 0;
    }
    if (arg === "--force") {
      force = true;
      continue;
    }
    if (arg === "--base-url" || arg === "--model" || arg === "--api-key") {
      const value = argv[i + 1];
      if (!value) {
        process.stderr.write(`byt init: ${arg} requires a value\n`);
        return 2;
      }
      if (arg === "--base-url") baseUrl = value;
      else if (arg === "--model") model = value;
      else apiKey = value;
      i += 1;
      continue;
    }
    process.stderr.write(`byt init: unknown option ${arg}\n`);
    return 2;
  }

  try {
    const result = await writeInitialConfig({ baseUrl, model, apiKey, force, env });
    process.stdout.write(
      `${result.replaced ? "Replaced" : "Created"} ${result.path} (mode 600)\n` +
        "Next: export BYT_API_KEY=... (if not stored), then run `byt doctor`.\n",
    );
    return 0;
  } catch (error) {
    process.stderr.write(`byt init: ${errorMessage(error)}\n`);
    return 1;
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
