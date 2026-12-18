export function rowsFor(users) {
  return users.map((user) => [user.id, user.name, user.email]);
}
