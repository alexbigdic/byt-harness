// User repository helpers.
// TODO: batch deletes to avoid serial queries
export function list(store) {
  return store.users;
}
