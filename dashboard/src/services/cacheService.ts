/**
 * Small in-memory TTL cache for non-sensitive, slowly changing dashboard reads.
 * Values are scoped to this browser tab/session and are never persisted.
 */
type CacheEntry<T> = { value: T; expiresAt: number };
const entries = new Map<string, CacheEntry<unknown>>();
const pending = new Map<string, Promise<unknown>>();
const counters = { hits: 0, misses: 0, loads: 0, invalidations: 0 };

export async function getOrLoadCache<T>(
  key: string,
  ttlMs: number,
  loader: () => Promise<T>
): Promise<T> {
  const now = Date.now();
  const cached = entries.get(key) as CacheEntry<T> | undefined;
  if (cached && cached.expiresAt > now) {
    counters.hits += 1;
    return cached.value;
  }
  counters.misses += 1;
  const inFlight = pending.get(key) as Promise<T> | undefined;
  if (inFlight) return inFlight;

  const request = (async () => {
    counters.loads += 1;
    try {
      const value = await loader();
      entries.set(key, { value, expiresAt: Date.now() + Math.max(0, ttlMs) });
      return value;
    } finally {
      pending.delete(key);
    }
  })();
  pending.set(key, request);
  return request;
}

export function invalidateCache(key?: string): void {
  if (key) entries.delete(key);
  else entries.clear();
  counters.invalidations += 1;
}

export function getCacheMetrics() {
  const total = counters.hits + counters.misses;
  return {
    ...counters,
    hitRate: total ? Number((counters.hits / total).toFixed(4)) : 0,
    estimatedReadsAvoided: counters.hits,
  };
}
