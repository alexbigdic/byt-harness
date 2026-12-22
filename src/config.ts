import { readFileSync } from "node:fs";
import type { ProviderKind } from "./providers/index.js";
import { parsePricing, type PricingTable } from "./pricing.js";
import { isProviderKind } from "./providers/index.js";
import { homedir } from "node:os";
import { join } from "node:path";

export interface FileConfig {
  provider?: ProviderKind;
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  systemPrompt?: string;
  maxTokens?: number;
  maxTotalTokens?: number;
  temperature?: number;
  contextWindow?: number;
  skillAutoApproveThreshold?: number;
  pricing?: PricingTable;
  skillAutoLearn?: boolean;
}

export interface ConfigOverrides {
  provider?: ProviderKind;
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  systemPrompt?: string;
  maxTokens?: number;
  maxTotalTokens?: number;
  temperature?: number;
  contextWindow?: number;
  skillAutoApproveThreshold?: number;
  pricing?: PricingTable;
  skillAutoLearn?: boolean;
}

export interface Config {
  provider: ProviderKind;
  apiKey: string;
  baseUrl: string;
  model: string;
  systemPrompt: string;
  maxTokens?: number;
  maxTotalTokens?: number;
  temperature?: number;
  contextWindow: number;
  skillAutoApproveThreshold?: number;
  pricing?: PricingTable;
  skillAutoLearn?: boolean;
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

export const DEFAULT_BASE_URL = "https://api.openai.com/v1";
export const ANTHROPIC_DEFAULT_BASE_URL = "https://api.anthropic.com/v1";
export const DEFAULT_MODEL = "gpt-4o-mini";
export const DEFAULT_CONTEXT_WINDOW = 128_000;
export const DEFAULT_SYSTEM_PROMPT =
  "You are byt, a terminal coding agent. Be concise and direct. " +
  "When you are unsure, inspect the workspace instead of guessing.";

export function defaultConfigPath(env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
  const override = env.BYT_CONFIG_PATH?.trim();
  return override ? override : join(home, ".byt-harness", "config.json");
}

export function loadFileConfig(path: string): FileConfig {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    if (isErrno(error, "ENOENT")) return {};
    throw new ConfigError(`Cannot read config file ${path}: ${errorMessage(error)}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new ConfigError(`Invalid JSON in ${path}: ${errorMessage(error)}`);
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ConfigError(`Config file ${path} must contain a JSON object`);
  }
  const obj = parsed as Record<string, unknown>;
  const contextWindow = optionalNumber(obj, "contextWindow", path);
  const skillAutoApproveThreshold = optionalNumber(obj, "skillAutoApproveThreshold", path);
  const skillAutoLearn = optionalBoolean(obj, "skillAutoLearn", path);
  let pricing: PricingTable | undefined;
  try {
    pricing = parsePricing(obj.pricing);
  } catch (error) {
    throw new ConfigError(`${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
  return {
    apiKey: optionalString(obj, "apiKey", path),
    baseUrl: optionalString(obj, "baseUrl", path),
    model: optionalString(obj, "model", path),
    systemPrompt: optionalString(obj, "systemPrompt", path),
    maxTokens: optionalNumber(obj, "maxTokens", path),
    maxTotalTokens: optionalNumber(obj, "maxTotalTokens", path),
    temperature: optionalNumber(obj, "temperature", path),
    ...(contextWindow === undefined ? {} : { contextWindow }),
    ...(skillAutoApproveThreshold === undefined ? {} : { skillAutoApproveThreshold }),
    ...(pricing === undefined ? {} : { pricing }),
    ...(skillAutoLearn === undefined ? {} : { skillAutoLearn }),
  };
}

export function resolveConfig(input: {
  file?: FileConfig;
  env?: NodeJS.ProcessEnv;
  overrides?: ConfigOverrides;
} = {}): Config {
  const file = input.file ?? {};
  const env = input.env ?? process.env;
  const overrides = input.overrides ?? {};

  const providerValue = pick(overrides.provider, env.BYT_PROVIDER, file.provider) ?? "openai";
  if (!isProviderKind(providerValue)) {
    throw new ConfigError(`provider must be openai or anthropic, got "${providerValue}"`);
  }
  const provider: ProviderKind = providerValue;
  const apiKey =
    pick(overrides.apiKey, env.BYT_API_KEY, env.OPENAI_API_KEY, env.ANTHROPIC_API_KEY, file.apiKey) ?? "";
  const baseUrl =
    pick(overrides.baseUrl, env.BYT_BASE_URL, file.baseUrl) ??
    (provider === "anthropic" ? ANTHROPIC_DEFAULT_BASE_URL : DEFAULT_BASE_URL);
  const model = pick(overrides.model, env.BYT_MODEL, file.model) ?? DEFAULT_MODEL;
  const systemPrompt =
    pick(overrides.systemPrompt, env.BYT_SYSTEM_PROMPT, file.systemPrompt) ?? DEFAULT_SYSTEM_PROMPT;
  const maxTokens =
    overrides.maxTokens ??
    parseOptionalNumber(env.BYT_MAX_TOKENS, "BYT_MAX_TOKENS") ??
    file.maxTokens;
  const maxTotalTokens =
    overrides.maxTotalTokens ??
    parseOptionalNumber(env.BYT_MAX_TOTAL_TOKENS, "BYT_MAX_TOTAL_TOKENS") ??
    file.maxTotalTokens;
  const temperature =
    overrides.temperature ??
    parseOptionalNumber(env.BYT_TEMPERATURE, "BYT_TEMPERATURE") ??
    file.temperature;
  const contextWindow =
    overrides.contextWindow ??
    parseOptionalNumber(env.BYT_CONTEXT_WINDOW, "BYT_CONTEXT_WINDOW") ??
    file.contextWindow ??
    DEFAULT_CONTEXT_WINDOW;
  const skillAutoApproveThreshold =
    overrides.skillAutoApproveThreshold ??
    parseOptionalNumber(env.BYT_SKILL_AUTO_APPROVE, "BYT_SKILL_AUTO_APPROVE") ??
    file.skillAutoApproveThreshold;
  const skillAutoLearn =
    overrides.skillAutoLearn ??
    parseOptionalBoolean(env.BYT_SKILL_AUTO_LEARN) ??
    file.skillAutoLearn;
  let pricing: PricingTable | undefined;
  try {
    const envPricing = env.BYT_PRICING?.trim();
    pricing =
      overrides.pricing ??
      (envPricing ? parsePricing(JSON.parse(envPricing) as unknown) : undefined) ??
      file.pricing;
  } catch (error) {
    throw new ConfigError(`pricing: ${error instanceof Error ? error.message : String(error)}`);
  }

  assertHttpUrl(baseUrl);
  if (maxTokens !== undefined && (!Number.isInteger(maxTokens) || maxTokens <= 0)) {
    throw new ConfigError(`maxTokens must be a positive integer, got ${maxTokens}`);
  }
  if (maxTotalTokens !== undefined && (!Number.isInteger(maxTotalTokens) || maxTotalTokens <= 0)) {
    throw new ConfigError(`maxTotalTokens must be a positive integer, got ${maxTotalTokens}`);
  }
  if (temperature !== undefined && (temperature < 0 || temperature > 2)) {
    throw new ConfigError(`temperature must be between 0 and 2, got ${temperature}`);
  }
  if (!Number.isInteger(contextWindow) || contextWindow <= 0) {
    throw new ConfigError(`contextWindow must be a positive integer, got ${contextWindow}`);
  }

  return {
    provider,
    apiKey,
    baseUrl,
    model,
    systemPrompt,
    maxTokens,
    maxTotalTokens,
    temperature,
    contextWindow,
    ...(skillAutoApproveThreshold === undefined ? {} : { skillAutoApproveThreshold }),
    ...(skillAutoLearn === undefined ? {} : { skillAutoLearn }),
    ...(pricing === undefined ? {} : { pricing }),
  };
}

export function loadConfig(input: {
  env?: NodeJS.ProcessEnv;
  overrides?: ConfigOverrides;
} = {}): Config {
  const env = input.env ?? process.env;
  const file = loadFileConfig(defaultConfigPath(env));
  return resolveConfig({ file, env, overrides: input.overrides });
}

export function requireApiKeyForRemote(config: Config): void {
  if (config.apiKey) return;
  let host: string;
  try {
    host = new URL(config.baseUrl).host;
  } catch {
    return;
  }
  if (
    host === "api.openai.com" ||
    host.endsWith(".openai.com") ||
    host === "api.anthropic.com" ||
    host.endsWith(".anthropic.com")
  ) {
    throw new ConfigError(
      "No API key configured. Set BYT_API_KEY (or OPENAI_API_KEY), pass --api-key, " +
        "or add \"apiKey\" to ~/.byt-harness/config.json.",
    );
  }
}

function pick(...values: Array<string | undefined>): string | undefined {
  for (const value of values) {
    if (typeof value === "string" && value.trim() !== "") return value.trim();
  }
  return undefined;
}

function parseOptionalBoolean(value: string | undefined): boolean | undefined {
  if (value === undefined || value.trim() === "") return undefined;
  const normalized = value.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "off"].includes(normalized)) return false;
  throw new ConfigError(`expected a boolean, got "${value}"`);
}

function parseOptionalNumber(value: string | undefined, name: string): number | undefined {
  if (value === undefined || value.trim() === "") return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new ConfigError(`${name} must be a number, got "${value}"`);
  return parsed;
}

function optionalString(obj: Record<string, unknown>, key: string, path: string): string | undefined {
  const value = obj[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new ConfigError(`${path}: "${key}" must be a string`);
  return value;
}

function optionalBoolean(
  obj: Record<string, unknown>,
  key: string,
  path: string,
): boolean | undefined {
  const value = obj[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "boolean") throw new ConfigError(`${path}: "${key}" must be a boolean`);
  return value;
}

function optionalNumber(obj: Record<string, unknown>, key: string, path: string): number | undefined {
  const value = obj[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new ConfigError(`${path}: "${key}" must be a number`);
  }
  return value;
}

function assertHttpUrl(value: string): void {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ConfigError(`baseUrl must be a valid URL, got "${value}"`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new ConfigError(`baseUrl must use http or https, got "${url.protocol}"`);
  }
}

function isErrno(error: unknown, code: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === code
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
