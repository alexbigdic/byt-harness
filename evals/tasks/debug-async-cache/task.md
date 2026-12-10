Fix the failing async cache tests.

`src/cache.js` implements a small TTL cache. It must:

- share one in-flight loader call when several `get(key)` calls overlap;
- cache successful values until the TTL expires;
- never cache a rejected load, so a later `get` retries the loader;
- keep different keys independent.

Do not change the tests. Run `npm test` and make it pass.
