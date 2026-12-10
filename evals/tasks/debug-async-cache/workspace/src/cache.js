export class AsyncCache {
  constructor(loader, { ttlMs = 1000 } = {}) {
    this.loader = loader;
    this.ttlMs = ttlMs;
    this.entries = new Map();
  }

  async get(key) {
    const entry = this.entries.get(key);
    if (entry && entry.expiresAt > Date.now()) return entry.value;

    const value = await this.loader(key);
    this.entries.set(key, { value, expiresAt: Date.now() + this.ttlMs });
    return value;
  }
}
