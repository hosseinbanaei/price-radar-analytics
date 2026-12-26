/** Fixed-window in-process rate limiter. Suitable for a single instance. */
export function createRateLimiter({ now = Date.now } = {}) {
  const buckets = new Map();
  return {
    /** Returns {allowed, remaining, resetMs}. */
    hit(key, limit, windowMs = 60_000) {
      const t = now();
      let b = buckets.get(key);
      if (!b || t >= b.reset) {
        b = { count: 0, reset: t + windowMs };
        buckets.set(key, b);
      }
      b.count += 1;
      if (buckets.size > 10_000) for (const [k, v] of buckets) if (t >= v.reset) buckets.delete(k);
      return { allowed: b.count <= limit, remaining: Math.max(0, limit - b.count), resetMs: b.reset - t };
    },
  };
}
