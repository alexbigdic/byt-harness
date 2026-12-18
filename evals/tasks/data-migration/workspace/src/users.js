import { readFile } from "node:fs/promises";

export async function loadUsers(path = "data/users.json") {
  const raw = JSON.parse(await readFile(path, "utf8"));
  return raw.map((record) => ({
    id: record.id,
    name: record.full_name,
    email: record.email,
  }));
}
