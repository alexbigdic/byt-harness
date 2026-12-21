import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { SessionStore } from "./store.js";

async function seed(): Promise<{ store: SessionStore; root: string }> {
  const root = await mkdtemp(join(tmpdir(), "byt-search-"));
  const store = new SessionStore(root);
  const deploy = await store.create({ workspace: "/w", model: "m", title: "deploy notes" });
  await store.append(deploy.id, { role: "user", content: "How do I roll back a deployment?" });
  await store.append(deploy.id, {
    role: "assistant",
    content: "Check out the previous tag and redeploy it. The rollback is safe.",
  });
  const lunch = await store.create({ workspace: "/w", model: "m", title: "lunch" });
  await store.append(lunch.id, { role: "user", content: "Where should we eat lunch?" });
  await store.append(lunch.id, { role: "assistant", content: "Any noodle place is fine." });
  const parser = await store.create({ workspace: "/other", model: "m", title: "parser" });
  await store.append(parser.id, { role: "user", content: "The parser rejects the deployment config." });
  await store.append(parser.id, { role: "assistant", content: "I fixed the rollback parser." });
  return { store, root };
}

test("ranks sessions by relevance and returns a matching snippet", async () => {
  const { store, root } = await seed();
  try {
    const hits = await store.searchSessions("rollback deployment");
    assert.ok(hits.length >= 2);
    for (let i = 1; i < hits.length; i += 1) {
      assert.ok(hits[i - 1]!.score >= hits[i]!.score, "hits are sorted by score");
    }
    assert.match(hits[0]!.snippet, /rollback|deployment/i);
    // An unambiguous query puts the right session first.
    const lunch = await store.searchSessions("noodle lunch");
    assert.equal(lunch[0]!.meta.title, "lunch");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("filters by workspace and returns nothing for unknown terms", async () => {
  const { store, root } = await seed();
  try {
    const scoped = await store.searchSessions("rollback parser", { workspace: "/other" });
    assert.equal(scoped.length, 1);
    assert.equal(scoped[0]!.meta.title, "parser");
    assert.deepEqual(await store.searchSessions("zzzz-nothing"), []);
    assert.deepEqual(await store.searchSessions("the and"), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("respects the limit and skips unreadable transcripts", async () => {
  const { store, root } = await seed();
  try {
    const all = await store.searchSessions("deployment rollback parser");
    assert.ok(all.length >= 2);
    const limited = await store.searchSessions("deployment rollback parser", { limit: 1 });
    assert.equal(limited.length, 1);
    const empty = await store.create({ workspace: "/w", model: "m", title: "empty" });
    await store.append(empty.id, { role: "user", content: "deployment" });
    const hits = await store.searchSessions("deployment");
    assert.ok(hits.some((hit) => hit.meta.id === empty.id));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
