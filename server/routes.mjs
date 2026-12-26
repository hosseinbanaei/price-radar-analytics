import { createHash } from 'node:crypto';
import { HttpError } from './http.mjs';
import { s } from './validate.mjs';
import { hashPassword, issueToken, revokeToken, verifyPassword } from './auth.mjs';
import { forecast } from './forecast/index.mjs';
import { tx } from './db.mjs';
import { cleanGtin, modelKey, normalizeText } from './matching.mjs';
import { RejectedError } from './collector/pipeline.mjs';
import { DAY_MS, isoDay } from './clock.mjs';

const DEMO_MAX_DAYS = 30;

const id = (v) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(404, 'Not found');
  return n;
};
const pageUrl = (value) => {
  try {
    return new URL(value);
  } catch {
    throw new HttpError(422, 'url is not a valid address');
  }
};
const created = (body) => ({ status: 201, body });
const DUMMY_HASH = hashPassword('not-a-real-password');

/** Route table. `auth`: none | user | admin. Docs for /api/openapi.json come from the same entries. */
export function buildRoutes(ctx) {
  const { db, cfg, clock, market, collector, log } = ctx;
  const routes = [];
  const route = (method, path, meta, handler) => routes.push({ method, path, ...meta, handler });

  // ---------- system and auth ----------
  route('GET', '/api/health', { auth: 'none', tag: 'System', summary: 'Liveness probe' }, () => ({ status: 'ok', time: clock.now().toISOString() }));

  route('GET', '/api/demo', { auth: 'none', tag: 'System', summary: 'Public demo account, when this server is a demo' }, () => ({
    // Public by design: the account of a demo is meant to be used by anyone.
    demo: cfg.demoMode ? { email: cfg.adminEmail, password: cfg.adminPassword, resetHours: cfg.demoResetHours } : null,
  }));

  route('POST', '/api/auth/login', { auth: 'none', tag: 'Auth', summary: 'Exchange credentials for a session token', body: s.object({ email: s.string({ min: 3, max: 200 }), password: s.string({ min: 1, max: 200, trim: false }) }) }, ({ body }) => {
    const u = db.prepare('SELECT * FROM users WHERE email = ?').get(body.email.toLowerCase());
    const ok = verifyPassword(body.password, u ? u.password_hash : DUMMY_HASH);
    if (!u || !ok) throw new HttpError(401, 'Invalid email or password');
    const t = issueToken(db, { userId: u.id, kind: 'session', name: 'web session', ttlHours: cfg.sessionTtlHours });
    return { token: t.token, expiresAt: t.expiresAt, user: { id: u.id, email: u.email, role: u.role } };
  });

  route('POST', '/api/auth/logout', { auth: 'user', tag: 'Auth', summary: 'Revoke the current token' }, ({ user }) => {
    revokeToken(db, user.tokenId, user.id);
    return { ok: true };
  });

  route('GET', '/api/me', { auth: 'user', tag: 'Auth', summary: 'Current user' }, ({ user }) => ({ id: user.id, email: user.email, role: user.role, demoDate: isoDay(clock.now()) }));

  route('GET', '/api/tokens', { auth: 'user', tag: 'Auth', summary: 'List API tokens (for the browser extension)' }, ({ user }) => ({
    tokens: db.prepare("SELECT id, name, created_at AS createdAt, last_used_at AS lastUsedAt FROM tokens WHERE user_id = ? AND kind = 'api' ORDER BY id DESC").all(user.id),
  }));
  route('POST', '/api/tokens', { auth: 'user', tag: 'Auth', summary: 'Create an API token; the secret is shown once', body: s.object({ name: s.string({ min: 1, max: 60 }) }) }, ({ user, body }) => {
    if (db.prepare("SELECT COUNT(*) AS n FROM tokens WHERE user_id = ? AND kind = 'api'").get(user.id).n >= 10) throw new HttpError(409, 'Token limit reached (10)');
    const t = issueToken(db, { userId: user.id, kind: 'api', name: body.name });
    return created({ id: t.id, name: body.name, token: t.token });
  });
  route('DELETE', '/api/tokens/:id', { auth: 'user', tag: 'Auth', summary: 'Revoke an API token' }, ({ user, params }) => {
    if (!revokeToken(db, id(params.id), user.id)) throw new HttpError(404, 'Not found');
    return { ok: true };
  });

  // ---------- market and catalogue ----------
  route('GET', '/api/overview', { auth: 'user', tag: 'Market', summary: 'Market overview: KPIs, price indices, store comparison, movers and insights' }, () => market.overview());
  route('GET', '/api/categories', { auth: 'user', tag: 'Market', summary: 'Categories with product counts' }, () => ({ categories: market.categories() }));
  route('GET', '/api/stores', { auth: 'user', tag: 'Market', summary: 'Stores' }, () => ({ stores: db.prepare('SELECT id, slug, name, base_url AS baseUrl, adapter, currency, enabled FROM stores ORDER BY name').all() }));

  route('GET', '/api/products', { auth: 'user', tag: 'Catalogue', summary: 'Search and filter products', query: { q: 'text search', category: 'category name', store: 'store slug', sort: 'name | price_asc | price_desc | drop | rise', inStock: '1 for in-stock only' } }, ({ user, query }) => ({
    products: market.catalog({ q: query.q, category: query.category, store: query.store, sort: query.sort, inStock: query.inStock === '1', userId: user.id }),
  }));

  route('GET', '/api/products/:id', { auth: 'user', tag: 'Catalogue', summary: 'Product detail with per-store listings and statistics' }, ({ user, params }) => {
    const p = market.product(id(params.id));
    if (!p) throw new HttpError(404, 'Product not found');
    const lists = db.prepare('SELECT w.id, w.name FROM watchlists w JOIN watchlist_items wi ON wi.watchlist_id = w.id WHERE w.user_id = ? AND wi.product_id = ?').all(user.id, p.id);
    const rules = db.prepare('SELECT id, type, threshold, enabled, cooldown_hours AS cooldownHours FROM alert_rules WHERE user_id = ? AND product_id = ?').all(user.id, p.id);
    const sources = p.sources.map((x) => ({ id: x.id, store: x.store, slug: x.storeSlug, title: x.title, url: x.url, price: x.price, available: x.available, observedAt: x.observedAt, status: x.status, method: x.method, confidence: x.confidence, active: x.active }));
    const live = sources.filter((x) => x.status === 'confirmed' && x.active && x.available).sort((a, b) => a.price - b.price);
    return { ...market.summary(p), attributes: p.attributes, stats: p.stats, sources, cheapest: live[0] ?? null, spread: live.length > 1 ? Math.round(((live.at(-1).price / live[0].price - 1) * 100) * 10) / 10 : null, watchlists: lists, rules };
  });

  route('GET', '/api/products/:id/history', { auth: 'user', tag: 'Catalogue', summary: 'Daily observed prices per store and the best price', query: { days: '7-730, default 180' } }, ({ params, query }) => {
    const days = Math.min(730, Math.max(7, Number(query.days) || 180));
    const h = market.history(id(params.id), days);
    if (!h) throw new HttpError(404, 'Product not found');
    return h;
  });

  function forecastFor(productId, refresh = false) {
    const series = market.forecastSeries(productId);
    if (!series) return null;
    const asOf = series.at(-1)?.date ?? isoDay(clock.now());
    const sig = `${series.length}:${series.at(-1)?.value}`;
    const row = db.prepare('SELECT result FROM forecasts WHERE product_id = ? AND as_of = ?').get(productId, asOf);
    if (row && !refresh) {
      const cached = JSON.parse(row.result);
      if (cached.signature === sig) return cached;
    }
    const f = { ...forecast(series), signature: sig, asOf, unit: 'USD', generatedAt: clock.now().toISOString() };
    db.prepare(
      `INSERT INTO forecasts (product_id, as_of, generated_at, model, reliability, horizon_days, result) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(product_id, as_of) DO UPDATE SET generated_at = excluded.generated_at, model = excluded.model, reliability = excluded.reliability, horizon_days = excluded.horizon_days, result = excluded.result`,
    ).run(productId, asOf, f.generatedAt, f.model, f.reliability, f.horizon, JSON.stringify(f));
    return f;
  }

  route('GET', '/api/products/:id/forecast', { auth: 'user', tag: 'Catalogue', summary: 'Price forecast with uncertainty, backtest results and a reliability label', query: { refresh: '1 to recompute' } }, ({ params, query }) => {
    const f = forecastFor(id(params.id), query.refresh === '1');
    if (!f) throw new HttpError(404, 'Product not found');
    return f;
  });

  // ---------- matching review ----------
  route('GET', '/api/mappings/review', { auth: 'user', tag: 'Matching', summary: 'Listings the matcher was not sure about' }, () => {
    const rows = db
      .prepare(
        `SELECT ps.id, ps.title, ps.url, ps.match_method AS method, ps.match_confidence AS confidence, ps.match_note AS note, ps.last_price_cents AS price,
                st.name AS store, p.id AS productId, p.name AS productName, p.brand, p.gtin
         FROM product_sources ps JOIN stores st ON st.id = ps.store_id JOIN products p ON p.id = ps.product_id
         WHERE ps.match_status = 'review' ORDER BY ps.match_confidence DESC, ps.id`,
      )
      .all();
    return { items: rows };
  });

  function reviewSource(sourceId) {
    const src = db.prepare("SELECT * FROM product_sources WHERE id = ? AND match_status = 'review'").get(sourceId);
    if (!src) throw new HttpError(404, 'No such listing in review');
    return src;
  }
  route('POST', '/api/mappings/:id/confirm', { auth: 'admin', tag: 'Matching', summary: 'Accept the proposed product match' }, ({ params }) => {
    reviewSource(id(params.id));
    db.prepare("UPDATE product_sources SET match_status = 'confirmed', match_method = 'manual', match_confidence = 1, match_note = 'confirmed by reviewer' WHERE id = ?").run(id(params.id));
    return { ok: true };
  });
  route('POST', '/api/mappings/:id/reject', { auth: 'admin', tag: 'Matching', summary: 'Reject the match; the listing becomes its own product' }, ({ params }) => {
    const src = reviewSource(id(params.id));
    const old = db.prepare('SELECT * FROM products WHERE id = ?').get(src.product_id);
    const brand = normalizeText(src.title).startsWith(normalizeText(old.brand)) ? old.brand : src.title.split(/\s+/)[0];
    tx(db, () => {
      const pid = Number(db.prepare('INSERT INTO products (gtin, brand, model, name, category, image_url, attributes, created_at) VALUES (NULL, ?, NULL, ?, ?, ?, ?, ?)').run(brand, src.title, old.category, old.image_url, '{}', clock.now().toISOString()).lastInsertRowid);
      db.prepare("UPDATE product_sources SET product_id = ?, match_status = 'confirmed', match_method = 'manual', match_confidence = 1, match_note = 'split by reviewer' WHERE id = ?").run(pid, src.id);
    });
    return { ok: true };
  });

  // ---------- watchlists ----------
  const ownList = (user, listId) => {
    const w = db.prepare('SELECT * FROM watchlists WHERE id = ? AND user_id = ?').get(listId, user.id);
    if (!w) throw new HttpError(404, 'Watchlist not found');
    return w;
  };
  route('GET', '/api/watchlists', { auth: 'user', tag: 'Watchlists', summary: 'Watchlists with their products' }, ({ user }) => {
    const lists = db.prepare('SELECT id, name, created_at AS createdAt FROM watchlists WHERE user_id = ? ORDER BY id').all(user.id);
    const items = db.prepare('SELECT wi.watchlist_id AS wid, wi.product_id AS pid, wi.added_at AS addedAt FROM watchlist_items wi JOIN watchlists w ON w.id = wi.watchlist_id WHERE w.user_id = ? ORDER BY wi.added_at').all(user.id);
    return {
      watchlists: lists.map((l) => ({
        ...l,
        items: items.filter((i) => i.wid === l.id).map((i) => ({ ...(market.product(i.pid) ? market.summary(market.product(i.pid)) : { id: i.pid, name: 'Unavailable' }), addedAt: i.addedAt })),
      })),
    };
  });
  route('POST', '/api/watchlists', { auth: 'user', tag: 'Watchlists', summary: 'Create a watchlist', body: s.object({ name: s.string({ min: 1, max: 60 }) }) }, ({ user, body }) => {
    if (db.prepare('SELECT 1 FROM watchlists WHERE user_id = ? AND name = ?').get(user.id, body.name)) throw new HttpError(409, 'A watchlist with that name exists');
    const r = db.prepare('INSERT INTO watchlists (user_id, name, created_at) VALUES (?, ?, ?)').run(user.id, body.name, clock.now().toISOString());
    return created({ id: Number(r.lastInsertRowid), name: body.name });
  });
  route('DELETE', '/api/watchlists/:id', { auth: 'user', tag: 'Watchlists', summary: 'Delete a watchlist' }, ({ user, params }) => {
    ownList(user, id(params.id));
    db.prepare('DELETE FROM watchlists WHERE id = ?').run(id(params.id));
    return { ok: true };
  });
  route('PUT', '/api/watchlists/:id/items/:productId', { auth: 'user', tag: 'Watchlists', summary: 'Add a product to a watchlist (idempotent)' }, ({ user, params }) => {
    ownList(user, id(params.id));
    if (!market.product(id(params.productId))) throw new HttpError(404, 'Product not found');
    db.prepare('INSERT OR IGNORE INTO watchlist_items (watchlist_id, product_id, added_at) VALUES (?, ?, ?)').run(id(params.id), id(params.productId), clock.now().toISOString());
    return { ok: true };
  });
  route('DELETE', '/api/watchlists/:id/items/:productId', { auth: 'user', tag: 'Watchlists', summary: 'Remove a product from a watchlist' }, ({ user, params }) => {
    ownList(user, id(params.id));
    db.prepare('DELETE FROM watchlist_items WHERE watchlist_id = ? AND product_id = ?').run(id(params.id), id(params.productId));
    return { ok: true };
  });

  // ---------- alerts ----------
  const RULE_TYPES = ['price_drop', 'price_increase', 'target_price', 'back_in_stock', 'market_move'];
  const ruleFields = {
    type: s.enum(RULE_TYPES),
    productId: s.int({ min: 1, optional: true }),
    category: s.string({ min: 1, max: 60, optional: true }),
    threshold: s.number({ min: 0.01, max: 1_000_000, optional: true }),
    cooldownHours: s.number({ min: 0, max: 720, optional: true }),
  };
  const ruleOut = (r) => ({ id: r.id, type: r.type, productId: r.product_id, category: r.category, threshold: r.threshold, cooldownHours: r.cooldown_hours, enabled: !!r.enabled, lastFiredAt: r.last_fired_at });

  function checkRule(r) {
    if (r.productId && !market.product(r.productId)) throw new HttpError(404, 'Product not found');
    if (r.type === 'target_price' && (!r.productId || !r.threshold)) throw new HttpError(422, 'target_price needs productId and a target price in dollars');
    if ((r.type === 'price_drop' || r.type === 'price_increase' || r.type === 'market_move') && r.threshold && r.threshold > 90) throw new HttpError(422, 'Percentage threshold must be 90 or less');
    if (r.type === 'market_move' && r.productId) throw new HttpError(422, 'market_move applies to categories, not a product');
  }
  route('GET', '/api/alert-rules', { auth: 'user', tag: 'Alerts', summary: 'Alert rules' }, ({ user }) => ({
    rules: db.prepare('SELECT r.*, p.name AS product_name FROM alert_rules r LEFT JOIN products p ON p.id = r.product_id WHERE r.user_id = ? ORDER BY r.id DESC').all(user.id).map((r) => ({ ...ruleOut(r), productName: r.product_name })),
  }));
  route('POST', '/api/alert-rules', { auth: 'user', tag: 'Alerts', summary: 'Create an alert rule. Thresholds are percent, except target_price (dollars).', body: s.object(ruleFields) }, ({ user, body }) => {
    checkRule(body);
    if (db.prepare('SELECT COUNT(*) AS n FROM alert_rules WHERE user_id = ?').get(user.id).n >= 100) throw new HttpError(409, 'Rule limit reached (100)');
    const threshold = body.threshold ?? (body.type === 'price_drop' || body.type === 'price_increase' || body.type === 'market_move' ? 5 : null);
    const r = db.prepare('INSERT INTO alert_rules (user_id, product_id, category, type, threshold, cooldown_hours, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(user.id, body.productId ?? null, body.category ?? null, body.type, threshold, body.cooldownHours ?? 12, clock.now().toISOString());
    return created(ruleOut(db.prepare('SELECT * FROM alert_rules WHERE id = ?').get(Number(r.lastInsertRowid))));
  });
  route('PATCH', '/api/alert-rules/:id', { auth: 'user', tag: 'Alerts', summary: 'Update threshold, cooldown or enabled state', body: s.object({ threshold: s.number({ min: 0.01, max: 1_000_000, optional: true }), cooldownHours: s.number({ min: 0, max: 720, optional: true }), enabled: s.bool({ optional: true }) }) }, ({ user, params, body }) => {
    const r = db.prepare('SELECT * FROM alert_rules WHERE id = ? AND user_id = ?').get(id(params.id), user.id);
    if (!r) throw new HttpError(404, 'Rule not found');
    // The limits of creation also hold for an update.
    if (body.threshold !== undefined) checkRule({ type: r.type, productId: r.product_id, threshold: body.threshold });
    db.prepare('UPDATE alert_rules SET threshold = ?, cooldown_hours = ?, enabled = ? WHERE id = ?').run(body.threshold ?? r.threshold, body.cooldownHours ?? r.cooldown_hours, body.enabled === undefined ? r.enabled : body.enabled ? 1 : 0, r.id);
    return ruleOut(db.prepare('SELECT * FROM alert_rules WHERE id = ?').get(r.id));
  });
  route('DELETE', '/api/alert-rules/:id', { auth: 'user', tag: 'Alerts', summary: 'Delete a rule' }, ({ user, params }) => {
    if (!db.prepare('DELETE FROM alert_rules WHERE id = ? AND user_id = ?').run(id(params.id), user.id).changes) throw new HttpError(404, 'Rule not found');
    return { ok: true };
  });
  route('GET', '/api/notifications', { auth: 'user', tag: 'Alerts', summary: 'In-app notifications, newest first' }, ({ user }) => ({
    unread: db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL').get(user.id).n,
    notifications: db.prepare('SELECT id, type, title, body, product_id AS productId, created_at AS createdAt, read_at AS readAt FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 100').all(user.id),
  }));
  route('POST', '/api/notifications/read', { auth: 'user', tag: 'Alerts', summary: 'Mark notifications read (all when ids is omitted)', body: s.object({ ids: s.array(s.int({ min: 1 }), { optional: true }) }) }, ({ user, body }) => {
    const now = clock.now().toISOString();
    if (!body.ids) db.prepare('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL').run(now, user.id);
    else for (const nid of body.ids) db.prepare('UPDATE notifications SET read_at = ? WHERE id = ? AND user_id = ? AND read_at IS NULL').run(now, nid, user.id);
    return { ok: true };
  });

  // ---------- collection ----------
  route('GET', '/api/collection/status', { auth: 'user', tag: 'Collection', summary: 'Per-store collection health and recent jobs' }, () => {
    const stores = db.prepare('SELECT id, slug, name, enabled, refresh_minutes AS refreshMinutes, adapter FROM stores ORDER BY name').all().map((st) => {
      const last = db.prepare("SELECT status, finished_at AS finishedAt, items_seen AS itemsSeen, items_changed AS itemsChanged, items_rejected AS itemsRejected, error FROM collection_jobs WHERE store_id = ? AND status IN ('succeeded','failed','dead') ORDER BY id DESC LIMIT 1").get(st.id);
      const lastOk = db.prepare("SELECT finished_at AS t FROM collection_jobs WHERE store_id = ? AND status = 'succeeded' ORDER BY id DESC LIMIT 1").get(st.id);
      const open = db.prepare("SELECT COUNT(*) AS n FROM collection_jobs WHERE store_id = ? AND status IN ('queued','running')").get(st.id).n;
      const counts = db.prepare("SELECT COUNT(*) AS listings, SUM(match_status = 'review') AS review, SUM(last_available) AS inStock FROM product_sources WHERE store_id = ? AND active = 1").get(st.id);
      const recent = db.prepare("SELECT SUM(status = 'succeeded') AS ok, COUNT(*) AS n FROM (SELECT status FROM collection_jobs WHERE store_id = ? AND status IN ('succeeded','failed','dead') ORDER BY id DESC LIMIT 20)").get(st.id);
      return { ...st, enabled: !!st.enabled, last, lastSuccessAt: lastOk?.t ?? null, openJobs: open, listings: counts.listings, review: counts.review ?? 0, inStock: counts.inStock ?? 0, successRate: recent.n ? Math.round(((recent.ok ?? 0) / recent.n) * 100) : null };
    });
    const totals = db.prepare('SELECT COUNT(*) AS snapshots, MIN(observed_at) AS first, MAX(observed_at) AS last FROM price_snapshots').get();
    return { stores, totals, scheduler: { enabled: cfg.scheduler, tickSeconds: cfg.schedulerTickSeconds }, demoDate: isoDay(clock.now()) };
  });
  route('GET', '/api/collection/jobs', { auth: 'user', tag: 'Collection', summary: 'Recent collection jobs', query: { limit: '1-100, default 30' } }, ({ query }) => ({
    jobs: db.prepare(
      `SELECT j.id, st.name AS store, j.kind, j.status, j.attempts, j.max_attempts AS maxAttempts, j.trigger, j.created_at AS createdAt, j.started_at AS startedAt, j.finished_at AS finishedAt,
              j.items_seen AS itemsSeen, j.items_changed AS itemsChanged, j.items_rejected AS itemsRejected, j.error
       FROM collection_jobs j JOIN stores st ON st.id = j.store_id ORDER BY j.id DESC LIMIT ?`,
    ).all(Math.min(100, Math.max(1, Number(query.limit) || 30))),
  }));
  route('POST', '/api/collection/run', { auth: 'admin', tag: 'Collection', summary: 'Queue a collection job now', body: s.object({ store: s.string({ max: 60, optional: true }), kind: s.enum(['refresh', 'discover'], { optional: true }) }) }, ({ body }) => {
    const stores = body.store ? db.prepare('SELECT * FROM stores WHERE slug = ? AND enabled = 1').all(body.store) : db.prepare('SELECT * FROM stores WHERE enabled = 1').all();
    if (!stores.length) throw new HttpError(404, 'No such enabled store');
    const jobs = stores.map((st) => collector.enqueue(st.id, body.kind ?? 'refresh', 'manual'));
    collector.drain().catch((e) => log.error('manual drain failed', { error: e.message }));
    return { status: 202, body: { jobs } };
  });
  route('POST', '/api/demo/advance', { auth: 'admin', tag: 'Collection', summary: 'Move the demo clock forward one day and collect, to watch alerts and forecasts react', body: s.object({ days: s.int({ min: 1, max: 1, optional: true }) }) }, async () => {
    // Every advanced day adds a snapshot per listing; the cap keeps a public demo small.
    if (cfg.demoMode && clock.now().getTime() - Date.now() >= DEMO_MAX_DAYS * DAY_MS) throw new HttpError(409, `The demo clock can be advanced ${DEMO_MAX_DAYS} days; it starts over at the next reset`);
    clock.advanceDays(1);
    for (const st of db.prepare("SELECT id FROM stores WHERE enabled = 1 AND adapter != 'extension'").all()) collector.enqueue(st.id, 'refresh', 'demo');
    await collector.drain();
    return { demoDate: isoDay(clock.now()) };
  });

  // ---------- browser extension ----------
  const captureSchema = s.object({
    url: s.string({ min: 8, max: 2000, pattern: /^https?:\/\// }),
    title: s.string({ min: 1, max: 300 }),
    price: s.number({ min: 0.01, max: 1_000_000 }),
    currency: s.string({ min: 3, max: 3, pattern: /^[A-Za-z]{3}$/, optional: true }),
    brand: s.string({ max: 100, optional: true }),
    model: s.string({ max: 100, optional: true }),
    gtin: s.string({ max: 20, optional: true }),
    sku: s.string({ max: 120, optional: true }),
    image: s.string({ max: 2000, optional: true }),
    category: s.string({ max: 100, optional: true }),
    available: s.bool({ optional: true }),
  });
  const normUrl = (u) => {
    const x = new URL(u);
    return `${x.origin}${x.pathname.replace(/\/$/, '')}`;
  };

  route('POST', '/api/extension/lookup', { auth: 'user', tag: 'Extension', summary: 'Is the product on this page already tracked?', body: s.object({ url: s.string({ min: 8, max: 2000, pattern: /^https?:\/\// }), gtin: s.string({ max: 20, optional: true }), brand: s.string({ max: 100, optional: true }), model: s.string({ max: 100, optional: true }) }) }, ({ user, body }) => {
    pageUrl(body.url);
    const wanted = normUrl(body.url);
    let hit = null;
    let by = null;
    for (const r of db.prepare("SELECT product_id AS pid, url FROM product_sources WHERE match_status = 'confirmed'").all()) {
      try {
        if (normUrl(r.url) === wanted) {
          hit = r.pid;
          by = 'url';
          break;
        }
      } catch {
        // skip unparsable stored URLs
      }
    }
    const gtin = cleanGtin(body.gtin);
    if (!hit && gtin) {
      hit = db.prepare('SELECT id FROM products WHERE gtin = ?').get(gtin)?.id ?? null;
      by = hit ? 'gtin' : null;
    }
    if (!hit && body.brand && body.model) {
      const b = normalizeText(body.brand);
      const m = modelKey(body.model);
      const candidates = db.prepare('SELECT id, brand, model FROM products').all().filter((p) => normalizeText(p.brand) === b && modelKey(p.model) === m);
      if (candidates.length === 1) {
        hit = candidates[0].id;
        by = 'model';
      }
    }
    const p = hit && market.product(hit);
    if (!p) return { tracked: false, product: null };
    const inList = !!db.prepare('SELECT 1 FROM watchlist_items wi JOIN watchlists w ON w.id = wi.watchlist_id WHERE w.user_id = ? AND wi.product_id = ?').get(user.id, p.id);
    return { tracked: inList, known: true, matchedBy: by, product: { id: p.id, name: p.name, price: p.stats.current, url: `${cfg.publicUrl}/#/product/${p.id}` } };
  });

  route('POST', '/api/extension/track', { auth: 'user', tag: 'Extension', summary: 'Add the product on this page: records an observation and adds it to the default watchlist', body: captureSchema }, ({ user, body }) => {
    const page = pageUrl(body.url);
    const origin = page.hostname.toLowerCase();
    const slug = `web-${origin.replace(/[^a-z0-9.-]/g, '')}`.slice(0, 80);
    const currency = (body.currency ?? 'USD').toUpperCase();
    let store = db.prepare('SELECT * FROM stores WHERE slug = ?').get(slug);
    if (!store) {
      db.prepare("INSERT INTO stores (slug, name, base_url, adapter, currency, enabled) VALUES (?, ?, ?, 'extension', ?, 0)").run(slug, origin, page.origin, currency);
      store = db.prepare('SELECT * FROM stores WHERE slug = ?').get(slug);
    }
    if (store.currency !== currency) throw new HttpError(422, `This site was first captured in ${store.currency}; cannot mix ${currency}`);
    const sku = (body.sku || createHash('sha1').update(normUrl(body.url)).digest('hex').slice(0, 16)).slice(0, 120);
    const raw = { sku, title: body.title, brand: body.brand || body.title.split(/\s+/)[0], model: body.model ?? null, gtin: body.gtin ?? null, category: body.category ?? null, price: body.price, listPrice: null, currency, available: body.available ?? true, image: body.image ?? null, attrs: {} };
    let r;
    try {
      r = ctx.pipeline.ingest({ store, raw, url: body.url, observedAt: clock.now() });
    } catch (e) {
      if (e instanceof RejectedError) throw new HttpError(422, e.message);
      throw e;
    }
    let list = db.prepare('SELECT id FROM watchlists WHERE user_id = ? ORDER BY id LIMIT 1').get(user.id);
    if (!list) list = { id: Number(db.prepare('INSERT INTO watchlists (user_id, name, created_at) VALUES (?, ?, ?)').run(user.id, 'My watchlist', clock.now().toISOString()).lastInsertRowid) };
    const source = db.prepare('SELECT match_status AS status, match_note AS note FROM product_sources WHERE id = ?').get(r.sourceId);
    db.prepare('INSERT OR IGNORE INTO watchlist_items (watchlist_id, product_id, added_at) VALUES (?, ?, ?)').run(list.id, r.productId, clock.now().toISOString());
    return { status: r.outcome === 'created' ? 201 : 200, body: { productId: r.productId, outcome: r.outcome, matchStatus: source.status, matchNote: source.note, url: `${cfg.publicUrl}/#/product/${r.productId}` } };
  });

  return routes;
}
