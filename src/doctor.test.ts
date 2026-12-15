import assert from "node:assert/strict";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { collectDoctorReport, formatDoctorReport } from "./doctor.js";

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "byt-doctor-"));
  const workspace = join(root, "workspace");
  const { mkdir } = await import("node:fs/promises");
  await mkdir(workspace);
  const configPath = join(root, "config.json");
  const sessions = join(root, "sessions");
  const env: NodeJS.ProcessEnv = {
    BYT_CONFIG_PATH: configPath,
    BYT_SESSIONS_DIR: sessions,
  };
  return { root, workspace, configPath, env };
}

test("doctor reports a usable configuration", async () => {
  const f = await fixture();
  try {
    await writeFile(
      f.configPath,
      JSON.stringify({ apiKey: "sk-test-key-1234", baseUrl: "https://example.test/v1", model: "m" }),
    );
    await chmod(f.configPath, 0o600);
    const report = await collectDoctorReport({ cwd: f.workspace, env: f.env });
    assert.equal(report.ok, true);
    assert.equal(report.checks.find((c) => c.name === "api key")?.status, "ok");
    assert.equal(report.checks.find((c) => c.name === "workspace")?.status, "ok");
    assert.equal(report.checks.find((c) => c.name === "sessions")?.status, "ok");
    assert.ok(["ok", "warn"].includes(report.checks.find((c) => c.name === "git")?.status ?? ""));
    assert.match(formatDoctorReport(report), /byt doctor/);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test("doctor warns without an API key and fails on invalid config", async () => {
  const f = await fixture();
  try {
    await writeFile(f.configPath, "{ not json");
    const broken = await collectDoctorReport({ cwd: f.workspace, env: f.env });
    assert.equal(broken.ok, false);
    assert.equal(broken.checks.find((c) => c.name === "config")?.status, "fail");

    await writeFile(f.configPath, JSON.stringify({ baseUrl: "https://example.test/v1" }));
    const noKey = await collectDoctorReport({ cwd: f.workspace, env: f.env });
    assert.equal(noKey.checks.find((c) => c.name === "api key")?.status, "warn");
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});


test("doctor --json emits the report as JSON", async () => {
  const { doctorMain } = await import("./doctor.js");
  const root = await mkdtemp(join(tmpdir(), "byt-doctor-"));
  const original = process.stdout.write.bind(process.stdout);
  let out = "";
  process.stdout.write = ((chunk: string | Uint8Array) => {
    out += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
    return true;
  }) as typeof process.stdout.write;
  try {
    const code = await doctorMain(["-C", root, "--json"], { BYT_CONFIG_PATH: join(root, "missing.json") });
    assert.equal(code, 0);
    const report = JSON.parse(out) as { checks: Array<{ name: string; status: string }>; ok: boolean };
    assert.equal(report.ok, true);
    assert.ok(report.checks.some((check) => check.name === "node" && check.status === "ok"));
  } finally {
    process.stdout.write = original;
    await rm(root, { recursive: true, force: true });
  }
});
