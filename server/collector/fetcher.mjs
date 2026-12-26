// Polite HTTP fetching: honours robots.txt and crawl delays, throttles per host,
// identifies itself, and never tries to get around access controls.

export class CollectError extends Error {
  constructor(message, { code, retryable = false, status = null, retryAfterMs = null } = {}) {
    super(message);
    this.code = code;
    this.retryable = retryable;
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

const UA_TOKEN = 'priceradarbot';

/** Parses robots.txt into {rules:[{allow,path}], crawlDelayMs} for our user agent. */
export function parseRobots(text) {
  const groups = [];
  let cur = null;
  let lastWasAgent = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const i = line.indexOf(':');
    if (i < 0) continue;
    const key = line.slice(0, i).trim().toLowerCase();
    const val = line.slice(i + 1).trim();
    if (key === 'user-agent') {
      if (!cur || !lastWasAgent) groups.push((cur = { agents: [], rules: [], delay: null }));
      cur.agents.push(val.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (!cur) continue;
    if (key === 'disallow' || key === 'allow') {
      if (val) cur.rules.push({ allow: key === 'allow', path: val });
      else if (key === 'disallow') cur.rules.push({ allow: true, path: '/' });
    } else if (key === 'crawl-delay' && Number.isFinite(Number(val))) cur.delay = Number(val) * 1000;
  }
  const specific = groups.find((g) => g.agents.some((a) => a !== '*' && UA_TOKEN.includes(a)));
  const g = specific || groups.find((g) => g.agents.includes('*'));
  return { rules: g?.rules ?? [], crawlDelayMs: g?.delay ?? 0 };
}

export function robotsAllows(parsed, path) {
  let best = null;
  for (const r of parsed.rules) {
    if (path.startsWith(r.path) && (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow))) best = r;
  }
  return best ? best.allow : true;
}

export function createFetcher({ fetchImpl = fetch, userAgent, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = Date.now, timeoutMs = 10_000, maxBytes = 2_000_000 } = {}) {
  const robotsCache = new Map(); // origin -> {parsed, expires}
  const nextSlot = new Map(); // host -> epoch ms

  async function request(url) {
    let res;
    try {
      res = await fetchImpl(url, { headers: { 'user-agent': userAgent, accept: 'text/html,application/json;q=0.9,*/*;q=0.5' }, redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) });
    } catch (err) {
      throw new CollectError(`network error: ${err.name}`, { code: 'network', retryable: true });
    }
    return res;
  }

  async function robotsFor(origin) {
    const hit = robotsCache.get(origin);
    if (hit && hit.expires > now()) return hit.parsed;
    const res = await request(`${origin}/robots.txt`);
    let parsed;
    if (res.status === 404 || res.status === 410) parsed = { rules: [], crawlDelayMs: 0 };
    else if (res.ok) parsed = parseRobots(await res.text());
    else throw new CollectError(`robots.txt unavailable (${res.status})`, { code: 'robots_unavailable', retryable: true, status: res.status });
    robotsCache.set(origin, { parsed, expires: now() + 3_600_000 });
    return parsed;
  }

  return {
    /** Fetches a URL as text. minDelayMs is the store's own politeness floor. */
    async get(url, { minDelayMs = 0 } = {}) {
      const u = new URL(url);
      const robots = await robotsFor(u.origin);
      if (!robotsAllows(robots, u.pathname)) throw new CollectError(`blocked by robots.txt: ${u.pathname}`, { code: 'robots_disallowed' });
      const wait = (nextSlot.get(u.host) ?? 0) - now();
      if (wait > 0) await sleep(wait);
      nextSlot.set(u.host, now() + Math.max(minDelayMs, robots.crawlDelayMs));

      const res = await request(url);
      if (res.status === 429 || res.status >= 500) {
        const ra = Number(res.headers.get('retry-after'));
        throw new CollectError(`upstream ${res.status}`, { code: 'upstream', retryable: true, status: res.status, retryAfterMs: Number.isFinite(ra) && ra > 0 ? ra * 1000 : null });
      }
      if (res.status === 401 || res.status === 403) throw new CollectError(`access denied (${res.status}); not bypassed`, { code: 'access_denied', status: res.status });
      if (res.status === 404 || res.status === 410) throw new CollectError('not found', { code: 'not_found', status: res.status });
      if (!res.ok) throw new CollectError(`unexpected status ${res.status}`, { code: 'unexpected', status: res.status });
      const text = await res.text();
      if (text.length > maxBytes) throw new CollectError('response too large', { code: 'too_large' });
      return { url, status: res.status, text };
    },
  };
}
