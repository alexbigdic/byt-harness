const cache = new Map();

async function get(key, loader, ttlMs = 50) {
  const now = Date.now();
  const entry = cache.get(key);
  if (entry && entry.expires > now) return entry.value;

  const promise = loader().then((value) => {
    cache.set(key, { value, expires: Date.now() + ttlMs });
    return value;
  });

  cache.set(key, { value: promise, expires: now + ttlMs });
  return promise;
}

function clear() {
  cache.clear();
}

module.exports = { get, clear };
