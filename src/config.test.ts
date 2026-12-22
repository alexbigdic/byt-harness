import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  ConfigError,
  DEFAULT_BASE_URL,
  DEFAULT_MODEL,
  loadFileConfig,
  resolveConfig,
} from "./config.js";

test("resolveConfig applies defaults", () => {
  const config = resolveConfig({ env: {}, file: {} });
  assert.equal(config.baseUrl, DEFAULT_BASE_URL);
  assert.equal(config.model, DEFAULT_MODEL);
  assert.equal(config.apiKey, "");
  assert.ok(config.systemPrompt.length > 0);
});

test("precedence is overrides > env > file", () => {
  const config = resolveConfig({
    file: { apiKey: "file-key", baseUrl: "https://file.example/v1", model: "file-model" },
    env: { BYT_API_KEY: "env-key", BYT_BASE_URL: "https://env.example/v1", BYT_MODEL: "env-model" },
    overrides: { model: "flag-model" },
  });
  assert.equal(config.apiKey, "env-key");
  assert.equal(config.baseUrl, "https://env.example/v1");
  assert.equal(config.model, "flag-model");
});

test("BYT_API_KEY wins over OPENAI_API_KEY", () => {
  const config = resolveConfig({ env: { BYT_API_KEY: "byt", OPENAI_API_KEY: "openai" } });
  assert.equal(config.apiKey, "byt");
});

test("blank values are treated as unset", () => {
  const config = resolveConfig({
    file: { model: "file-model" },
    env: { BYT_MODEL: "   " },
    overrides: { model: "" },
  });
  assert.equal(config.model, "file-model");
});

test("numeric env values are parsed", () => {
  const config = resolveConfig({
    env: { BYT_MAX_TOKENS: "256", BYT_MAX_TOTAL_TOKENS: "4096", BYT_TEMPERATURE: "0.5" },
  });
  assert.equal(config.maxTokens, 256);
  assert.equal(config.maxTotalTokens, 4096);
  assert.equal(config.temperature, 0.5);
});

test("invalid numbers and URLs are rejected", () => {
  assert.throws(() => resolveConfig({ env: { BYT_MAX_TOKENS: "nope" } }), ConfigError);
  assert.throws(() => resolveConfig({ overrides: { baseUrl: "ftp://example.com" } }), /http/);
  assert.throws(() => resolveConfig({ overrides: { temperature: 3 } }), /temperature/);
});

test("loadFileConfig reads JSON and rejects invalid files", () => {
  const dir = mkdtempSync(join(tmpdir(), "byt-config-"));
  const valid = join(dir, "valid.json");
  writeFileSync(valid, JSON.stringify({ model: "m", maxTokens: 10 }));
  assert.deepEqual(loadFileConfig(valid), {
    apiKey: undefined,
    baseUrl: undefined,
    model: "m",
    systemPrompt: undefined,
    maxTokens: 10,
    maxTotalTokens: undefined,
    temperature: undefined,
  });

  const invalid = join(dir, "invalid.json");
  writeFileSync(invalid, "{ nope");
  assert.throws(() => loadFileConfig(invalid), ConfigError);

  assert.deepEqual(loadFileConfig(join(dir, "missing.json")), {});
});

test("context window defaults and can be overridden", () => {
  assert.equal(resolveConfig({ env: {}, file: {} }).contextWindow, 128_000);
  assert.equal(resolveConfig({ env: { BYT_CONTEXT_WINDOW: "32000" } }).contextWindow, 32_000);
  assert.equal(resolveConfig({ overrides: { contextWindow: 64_000 } }).contextWindow, 64_000);
  assert.throws(() => resolveConfig({ env: { BYT_CONTEXT_WINDOW: "0" } }), ConfigError);
  assert.throws(() => resolveConfig({ overrides: { contextWindow: 1.5 } }), ConfigError);
});

test("parses pricing from the env and rejects invalid tables", () => {
  const config = resolveConfig({
    env: { BYT_PRICING: JSON.stringify({ "test-model": { input: 2, output: 8 } }) },
  });
  assert.deepEqual(config.pricing, { "test-model": { input: 2, output: 8 } });
  assert.throws(
    () => resolveConfig({ env: { BYT_PRICING: "{not json" } }),
    /pricing/,
  );
  assert.throws(
    () => resolveConfig({ env: { BYT_PRICING: JSON.stringify({ m: { input: -2, output: 1 } }) } }),
    /pricing/,
  );
});

test("reads the skill automation settings", () => {
  const config = resolveConfig({
    env: { BYT_SKILL_AUTO_APPROVE: "0.6", BYT_SKILL_AUTO_LEARN: "false" },
  });
  assert.equal(config.skillAutoApproveThreshold, 0.6);
  assert.equal(config.skillAutoLearn, false);
  assert.equal(resolveConfig({ env: {} }).skillAutoApproveThreshold, undefined);
  assert.equal(resolveConfig({ env: { BYT_SKILL_AUTO_LEARN: "yes" } }).skillAutoLearn, true);
  assert.throws(() => resolveConfig({ env: { BYT_SKILL_AUTO_LEARN: "maybe" } }), /boolean/);
});
