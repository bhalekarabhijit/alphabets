// Tiny in-memory TTL cache + in-flight request coalescing.
// Cuts Yahoo/NSE request volume by ~90%: repeated analyzes, watchlist
// scans and daily-pick batches hit RAM instead of the network.

const store = new Map();      // key -> { value, expiresAt }
const staleStore = new Map(); // key -> { value, storedAt } (last known real data, up to 24h)
const inflight = new Map();   // key -> Promise (dedups concurrent callers)

const STALE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_CACHE_ENTRIES = 2000;

// Periodic sweep so expired entries don't sit around in long-running servers.
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of store) {
    if (now > v.expiresAt) store.delete(k);
  }
  for (const [k, v] of staleStore) {
    if (now - v.storedAt > STALE_MAX_AGE_MS) staleStore.delete(k);
  }
}, 5 * 60 * 1000).unref?.();

/**
 * Returns true during NSE/BSE equity trading window (Mon-Fri 09:00-15:45 IST)
 * with a small pre-open/post-close buffer.
 */
export function isNseMarketHours(now = new Date()) {
  try {
    const ist = new Date(now.toLocaleString('en-US', { timeZone: 'Asia/Kolkata' }));
    const day = ist.getDay();
    if (day === 0 || day === 6) return false;
    const mins = ist.getHours() * 60 + ist.getMinutes();
    return mins >= 9 * 60 && mins <= 15 * 60 + 45;
  } catch {
    return true;
  }
}

export function marketTtl(liveMs, offHoursMs) {
  return isNseMarketHours() ? liveMs : offHoursMs;
}

export function cacheGet(key) {
  const entry = store.get(key);
  if (!entry) return undefined;
  if (Date.now() > entry.expiresAt) {
    store.delete(key);
    return undefined;
  }
  // LRU touch: move hot key to the back so active tickers aren't evicted.
  store.delete(key);
  store.set(key, entry);
  return entry.value;
}

/** Return last real (non-synthetic) value even after TTL expired, up to 24h. */
export function cacheGetStale(key) {
  const entry = staleStore.get(key);
  if (!entry) return undefined;
  if (Date.now() - entry.storedAt > STALE_MAX_AGE_MS) {
    staleStore.delete(key);
    return undefined;
  }
  return entry.value;
}

export function cacheSet(key, value, ttlMs) {
  const now = Date.now();
  if (store.has(key)) store.delete(key);
  store.set(key, { value, expiresAt: now + ttlMs });
  if (store.size > MAX_CACHE_ENTRIES) {
    store.delete(store.keys().next().value);
  }
  if (!value?._synthetic && value?.source !== 'synthetic' && !value?._stale) {
    if (staleStore.has(key)) staleStore.delete(key);
    staleStore.set(key, { value, storedAt: now });
    if (staleStore.size > MAX_CACHE_ENTRIES) {
      staleStore.delete(staleStore.keys().next().value);
    }
  }
}

// Run fn() once per key even under concurrent calls; cache the result.
export async function cached(key, ttlOrFn, fn) {
  const hit = cacheGet(key);
  if (hit !== undefined) return hit;

  if (inflight.has(key)) return inflight.get(key);

  const p = (async () => {
    try {
      const value = await fn();
      const ttlMs = typeof ttlOrFn === 'function' ? ttlOrFn() : ttlOrFn;
      // Never poison the cache with synthetic fallback failures or stale echoes
      if (!value?._synthetic && value?.source !== 'synthetic' && !value?._stale) {
        cacheSet(key, value, ttlMs);
      }
      return value;
    } finally {
      inflight.delete(key);
    }
  })();

  inflight.set(key, p);
  return p;
}

export function getCacheStats() {
  return {
    activeEntries: store.size,
    staleEntries: staleStore.size,
    inflight: inflight.size,
    marketHours: isNseMarketHours(),
  };
}

export const TTL = {
  QUOTE: 60 * 1000,          // 1 min — prices move fast
  CHART_INTRADAY: 5 * 60 * 1000,
  CHART_DAILY: 15 * 60 * 1000,
  FUNDAMENTALS: 6 * 60 * 60 * 1000, // 6 h — fundamentals barely move
  NEWS: 30 * 60 * 1000,
  SEARCH: 10 * 60 * 1000,
  DAILY_PICK: 12 * 60 * 60 * 1000,  // 12 h — it's a *daily* pick
};
