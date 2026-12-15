import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_AUTO_APPROVE_THRESHOLD, parseLearnArgs, resolveAutoApproveThreshold } from "./learn-cli.js";

test("parseLearnArgs reads the auto-approve flags", () => {
  const enabled = parseLearnArgs(["--auto-approve", "0.85", "--dry-run"]);
  assert.ok(!("error" in enabled) && !("help" in enabled));
  if ("error" in enabled || "help" in enabled) return;
  assert.equal(enabled.autoApprove, 0.85);
  assert.equal(enabled.dryRun, true);

  const disabled = parseLearnArgs(["--no-auto-approve"]);
  assert.ok(!("error" in disabled) && !("help" in disabled));
  if ("error" in disabled || "help" in disabled) return;
  assert.equal(disabled.noAutoApprove, true);

  assert.ok("error" in parseLearnArgs(["--auto-approve", "1.5"]));
  assert.ok("error" in parseLearnArgs(["--auto-approve", "high"]));
});

test("resolveAutoApproveThreshold follows CLI > env > config > default", () => {
  assert.equal(resolveAutoApproveThreshold({ noAutoApprove: false }, {}), DEFAULT_AUTO_APPROVE_THRESHOLD);
  assert.equal(resolveAutoApproveThreshold({ noAutoApprove: false }, {}, 0.4), 0.4);
  assert.equal(
    resolveAutoApproveThreshold({ noAutoApprove: false }, { BYT_SKILL_AUTO_APPROVE: "0.5" }, 0.4),
    0.5,
  );
  assert.equal(
    resolveAutoApproveThreshold({ noAutoApprove: false, autoApprove: 0.9 }, { BYT_SKILL_AUTO_APPROVE: "0.5" }, 0.4),
    0.9,
  );
  assert.equal(resolveAutoApproveThreshold({ noAutoApprove: true }, { BYT_SKILL_AUTO_APPROVE: "0.5" }), undefined);
  // Invalid env values are ignored rather than throwing.
  assert.equal(resolveAutoApproveThreshold({ noAutoApprove: false }, { BYT_SKILL_AUTO_APPROVE: "nope" }), DEFAULT_AUTO_APPROVE_THRESHOLD);
});
