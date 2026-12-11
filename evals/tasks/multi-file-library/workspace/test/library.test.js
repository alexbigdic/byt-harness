import assert from "node:assert/strict";
import test from "node:test";
import { createStore, dueDate, fineFor } from "../src/index.js";

const books = () => [
  { id: "b1", title: "Dune", copies: 2 },
  { id: "b2", title: "Emma", copies: 1 },
];

test("listBooks returns snapshots with total and available copies", () => {
  const store = createStore(books());
  const list = store.listBooks();
  assert.deepEqual(list, [
    { id: "b1", title: "Dune", copies: 2, available: 2 },
    { id: "b2", title: "Emma", copies: 1, available: 1 },
  ]);
  list[0].available = 99;
  assert.equal(store.listBooks()[0].available, 2);
});

test("checkout decrements availability and rejects when empty", () => {
  const store = createStore(books());
  const loan = store.checkout("b2", 7, new Date("2026-01-01T00:00:00Z"));
  assert.equal(loan.bookId, "b2");
  assert.equal(store.listBooks()[1].available, 0);
  assert.throws(() => store.checkout("b2"), /no copies available/);
});

test("dueDate adds whole UTC days", () => {
  assert.equal(dueDate("2026-01-31T10:00:00Z", 1), "2026-02-01T10:00:00.000Z");
  assert.equal(dueDate("2026-03-01T00:00:00Z", 14), "2026-03-15T00:00:00.000Z");
});

test("returnBook restores a copy and activeLoans excludes returned loans", () => {
  const store = createStore(books());
  const loan = store.checkout("b1", 14, new Date("2026-01-01T00:00:00Z"));
  assert.equal(store.activeLoans().length, 1);
  store.returnBook(loan.id, new Date("2026-01-02T00:00:00Z"));
  assert.equal(store.activeLoans().length, 0);
  assert.equal(store.listBooks()[0].available, 2);
});

test("fineFor charges fractional days at the given rate", () => {
  const loan = { due: "2026-01-01T00:00:00Z", returnedAt: null };
  assert.equal(fineFor(loan, new Date("2026-01-04T00:00:00Z")), 1.5);
  assert.equal(fineFor(loan, new Date("2026-01-04T00:00:00Z"), 1), 3);
  assert.equal(fineFor(loan, new Date("2026-01-01T00:00:00Z")), 0);
  assert.equal(fineFor({ ...loan, returnedAt: "2026-01-02T00:00:00Z" }, new Date("2026-01-04T00:00:00Z")), 0);
});

test("addBook keeps copies and availability in sync", () => {
  const store = createStore();
  store.addBook({ id: "b3", title: "New", copies: 3 });
  assert.deepEqual(store.listBooks(), [{ id: "b3", title: "New", copies: 3, available: 3 }]);
});
