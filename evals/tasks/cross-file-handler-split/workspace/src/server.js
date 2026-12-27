export function ok(data) {
  return { status: 200, body: data };
}

export function fail(status, message) {
  return { status, body: { error: message } };
}

export function findById(items, id) {
  return items.find((item) => item.id === id);
}

export function listUsers(store) {
  return ok([...store.users]);
}

export function createUser(store, input) {
  const name = typeof input.name === "string" ? input.name.trim() : "";
  const email = typeof input.email === "string" ? input.email.trim().toLowerCase() : "";
  if (!name || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return fail(400, "name and valid email are required");
  }
  if (store.users.some((user) => user.email === email)) return fail(409, "email already exists");
  const user = { id: `u${store.seq.u++}`, name, email };
  store.users.push(user);
  return { status: 201, body: user };
}

export function listProducts(store) {
  return ok([...store.products]);
}

export function createProduct(store, input) {
  const sku = typeof input.sku === "string" ? input.sku.trim().toUpperCase() : "";
  const price = Number(input.price);
  if (!sku || !Number.isFinite(price) || price <= 0) {
    return fail(400, "sku and a positive price are required");
  }
  if (store.products.some((product) => product.sku === sku)) return fail(409, "sku already exists");
  const product = { id: `p${store.seq.p++}`, sku, price: Math.round(price * 100) / 100 };
  store.products.push(product);
  return { status: 201, body: product };
}

export function listOrders(store) {
  return ok([...store.orders]);
}

export function getOrder(store, id) {
  const order = findById(store.orders, id);
  return order ? ok(order) : fail(404, "order not found");
}

export function createOrder(store, input) {
  const user = findById(store.users, input.userId);
  const product = findById(store.products, input.productId);
  const quantity = Number(input.quantity);
  if (!user) return fail(404, "user not found");
  if (!product) return fail(404, "product not found");
  if (!Number.isInteger(quantity) || quantity < 1) return fail(400, "quantity must be a positive integer");
  const order = {
    id: `o${store.seq.o++}`,
    userId: user.id,
    productId: product.id,
    quantity,
    total: Math.round(product.price * quantity * 100) / 100,
    status: "pending",
  };
  store.orders.push(order);
  return { status: 201, body: order };
}

export function handleRequest(request, store) {
  const method = String(request.method || "GET").toUpperCase();
  const path = String(request.path || "/");
  if (method === "GET" && path === "/users") return listUsers(store);
  if (method === "POST" && path === "/users") return createUser(store, request.body || {});
  if (method === "GET" && path === "/products") return listProducts(store);
  if (method === "POST" && path === "/products") return createProduct(store, request.body || {});
  if (method === "GET" && path === "/orders") return listOrders(store);
  if (method === "POST" && path === "/orders") return createOrder(store, request.body || {});
  const match = /^\/orders\/([^/]+)$/.exec(path);
  if (method === "GET" && match) return getOrder(store, match[1]);
  return fail(404, "not found");
}
