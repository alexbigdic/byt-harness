import assert from "node:assert/strict";
import { test } from "node:test";
import { AsyncCache } from "../src/cache.js";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("shares one in-flight load", async () => {
  let calls = 0;
  const cache = new AsyncCache(async (key) => {
    calls += 1;
    await sleep(20);
    return `${key}:${calls}`;
  });
  const values = await Promise.all([cache.get("a"), cache.get("a"), cache.get("a")]);
  assert.deepEqual(values, ["a:1", "a:1", "a:1"]);
  assert.equal(calls, 1);
});

test("caches successful values until the TTL expires", async () => {
  let calls = 0;
  const cache = new AsyncCache(async () => {
    calls += 1;
    return calls;
  }, { ttlMs: 10 });
  assert.equal(await cache.get("x"), 1);
  assert.equal(await cache.get("x"), 1);
  await sleep(25);
  assert.equal(await cache.get("x"), 2);
  assert.equal(calls, 2);
});

test("does not cache a rejected load", async () => {
  let calls = 0;
  const cache = new AsyncCache(async () => {
    calls += 1;
    if (calls === 1) throw new Error("transient");
    return 7;
  });
  await assert.rejects(cache.get("x"), /transient/);
  assert.equal(await cache.get("x"), 7);
  assert.equal(calls, 2);
});

test("keeps keys independent", async () => {
  const cache = new AsyncCache(async (key) => key.toUpperCase());
  assert.equal(await cache.get("a"), "A");
  assert.equal(await cache.get("b"), "B");
});
