const assert = require("node:assert/strict");
const { get, clear } = require("./src/cache");

(async () => {
  clear();
  let failOnce = true;
  await assert.rejects(
    get("a", async () => {
      if (failOnce) {
        failOnce = false;
        throw new Error("boom");
      }
      return "ok";
    }),
  );
  assert.equal(await get("a", async () => "ok"), "ok");

  clear();
  let calls = 0;
  assert.equal(await get("b", async () => `one-${++calls}`, 20), "one-1");
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(await get("b", async () => `two-${++calls}`, 20), "two-2");
  assert.equal(calls, 2);

  clear();
  console.log("cache tests passed");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
