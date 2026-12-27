import assert from "node:assert/strict";
import test from "node:test";
import { handleRequest } from "../src/server.js";

function freshStore() {
  return {
    users: [{ id: "u1", name: "Ada", email: "ada@example.com" }],
    products: [{ id: "p1", sku: "SKU-1", price: 12.5 }],
    orders: [],
    seq: { u: 2, p: 2, o: 1 },
  };
}

test("lists and creates users with validation", () => {
  const store = freshStore();
  assert.deepEqual(handleRequest({ method: "GET", path: "/users" }, store), {
    status: 200,
    body: [{ id: "u1", name: "Ada", email: "ada@example.com" }],
  });
  const invalid = handleRequest({ method: "POST", path: "/users", body: { name: "Bo", email: "nope" } }, store);
  assert.equal(invalid.status, 400);
  const duplicate = handleRequest(
    { method: "POST", path: "/users", body: { name: "Ada Two", email: "ADA@example.com" } },
    store,
  );
  assert.equal(duplicate.status, 409);
  const created = handleRequest(
    { method: "POST", path: "/users", body: { name: " Grace ", email: "Grace@Example.com" } },
    store,
  );
  assert.deepEqual(created, {
    status: 201,
    body: { id: "u2", name: "Grace", email: "grace@example.com" },
  });
});

test("creates products and orders with normalized fields", () => {
  const store = freshStore();
  assert.equal(handleRequest({ method: "POST", path: "/products", body: { sku: "sku-1", price: 4 } }, store).status, 409);
  const product = handleRequest(
    { method: "POST", path: "/products", body: { sku: " sku-2 ", price: 4.999 } },
    store,
  );
  assert.deepEqual(product, { status: 201, body: { id: "p2", sku: "SKU-2", price: 5 } });
  assert.equal(
    handleRequest({ method: "POST", path: "/orders", body: { userId: "u1", productId: "p1", quantity: 0 } }, store).status,
    400,
  );
  const order = handleRequest(
    { method: "POST", path: "/orders", body: { userId: "u1", productId: "p1", quantity: 3 } },
    store,
  );
  assert.deepEqual(order, {
    status: 201,
    body: { id: "o1", userId: "u1", productId: "p1", quantity: 3, total: 37.5, status: "pending" },
  });
  assert.deepEqual(handleRequest({ method: "GET", path: "/orders/o1" }, store), {
    status: 200,
    body: order.body,
  });
  assert.equal(handleRequest({ method: "GET", path: "/orders/o9" }, store).status, 404);
  assert.equal(handleRequest({ method: "GET", path: "/unknown" }, store).status, 404);
});

test("reports missing references on order creation", () => {
  const store = freshStore();
  assert.equal(handleRequest({ method: "POST", path: "/orders", body: { userId: "u9", productId: "p1", quantity: 1 } }, store).status, 404);
  assert.equal(handleRequest({ method: "POST", path: "/orders", body: { userId: "u1", productId: "p9", quantity: 1 } }, store).status, 404);
});
