// Lifetime of each cached performance range in milliseconds.
const PERFORMANCE_CACHE_TTL_MS = 60_000;

// Single process cache entry with its expiry timestamp.
interface CacheEntry<Value> {
  expiresAt: number;
  value: Value;
}

// Per-range response cache that receives time for deterministic tests.
export interface PerformanceCache<Value> {
  get(range: string, load: (range: string) => Promise<Value>): Promise<Value>;
}

/** Creates a memory cache with a fixed sixty-second TTL for each range. */
export function createPerformanceCache<Value>(
  now: () => number = Date.now,
): PerformanceCache<Value> {
  const entries = new Map<string, CacheEntry<Value>>();

  return {
    async get(range, load) {
      const cached = entries.get(range);
      if (cached && cached.expiresAt > now()) return cached.value;
      entries.delete(range);
      const value = await load(range);
      entries.set(range, { value, expiresAt: now() + PERFORMANCE_CACHE_TTL_MS });
      return value;
    },
  };
}
