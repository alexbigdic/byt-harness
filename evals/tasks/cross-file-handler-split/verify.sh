set -e
node --test
for f in src/handlers/common.js src/handlers/users.js src/handlers/products.js src/handlers/orders.js; do
  test -f "$f"
done
node --input-type=module -e '
import assert from "node:assert/strict";
import { ok, fail, findById } from "./src/handlers/common.js";
import { listUsers, createUser } from "./src/handlers/users.js";
import { listProducts, createProduct } from "./src/handlers/products.js";
import { listOrders, getOrder, createOrder } from "./src/handlers/orders.js";
assert.deepEqual(ok({ a: 1 }), { status: 200, body: { a: 1 } });
assert.deepEqual(fail(400, "bad"), { status: 400, body: { error: "bad" } });
assert.equal(findById([{ id: "a" }, { id: "b" }], "b").id, "b");
const store = { users: [], products: [], orders: [], seq: { u: 1, p: 1, o: 1 } };
const user = createUser(store, { name: "Lin", email: "lin@example.com" });
const product = createProduct(store, { sku: "x-1", price: 2.5 });
assert.equal(user.status, 201);
assert.equal(product.status, 201);
assert.equal(listUsers(store).status, 200);
assert.equal(listProducts(store).status, 200);
const order = createOrder(store, { userId: user.body.id, productId: product.body.id, quantity: 4 });
assert.equal(order.status, 201);
assert.equal(order.body.total, 10);
assert.deepEqual(getOrder(store, order.body.id), { status: 200, body: order.body });
assert.equal(listOrders(store).body.length, 1);
'
if grep -Eq 'function (create|list)(User|Order|Product)s?|function getOrder|function findById|function ok|function fail' src/server.js; then
  echo "handler implementations must move out of src/server.js" >&2
  exit 1
fi
grep -q "./handlers/users.js" src/server.js
grep -q "./handlers/products.js" src/server.js
grep -q "./handlers/orders.js" src/server.js
