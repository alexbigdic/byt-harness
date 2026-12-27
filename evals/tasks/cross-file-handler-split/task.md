This small service keeps all request handlers in `src/server.js`. Refactor it into focused
modules without changing behavior; `node --test` must stay green and the test file must not
be modified.

Create these files:

- `src/handlers/common.js` exporting `ok(data)`, `fail(status, message)` and `findById(items, id)`.
- `src/handlers/users.js` exporting `listUsers(store)` and `createUser(store, input)`.
- `src/handlers/products.js` exporting `listProducts(store)` and `createProduct(store, input)`.
- `src/handlers/orders.js` exporting `listOrders(store)`, `getOrder(store, id)` and `createOrder(store, input)`.

Move the existing handler implementations and helpers out of `src/server.js` into those files.
`src/server.js` must import them and keep only routing in `handleRequest(request, store)`
(plus re-exports if useful). The handlers must keep the same status codes, validation,
mutations and response shapes, and the project must still pass `node --test`.
