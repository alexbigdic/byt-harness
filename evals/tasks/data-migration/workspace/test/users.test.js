import assert from "node:assert/strict";
import test from "node:test";
import { loadUsers, rowsFor } from "../src/index.js";

test("loadUsers applies the migration rules", async () => {
  assert.deepEqual(await loadUsers(), [
    { id: 1, name: "Ada Lovelace", email: "ada@example.com" },
    { id: 2, name: "Katherine Johnson", email: "katherine@example.com" },
    { id: 3, name: "Grace Hopper", email: "grace@example.com" },
    { id: 5, name: "Edsger Dijkstra", email: "edsger@example.org" },
  ]);
});

test("rowsFor produces report rows", async () => {
  const rows = rowsFor(await loadUsers());
  assert.equal(rows.length, 4);
  assert.deepEqual(rows[0], [1, "Ada Lovelace", "ada@example.com"]);
});
