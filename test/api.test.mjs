import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { login, seededContext, withServer } from './helpers.mjs';
import { hashPassword, issueToken } from '../server/auth.mjs';

let ctx;
before(async () => {
  ctx = await seededContext();
});

test('protected routes need a token; public ones do not', () =>
  withServer(ctx, async ({ call }) => {
    assert.equal((await call('/api/health')).status, 200);
    assert.equal((await call('/api/products')).status, 401);
    assert.equal((await call('/api/products', { token: 'nope' })).status, 401);
    assert.equal((await call('/api/nothing', { token: 'x' })).status, 404);
  }));

test('login rejects bad credentials and is rate limited', () =>
  withServer(ctx, async ({ call }) => {
    const bad = await call('/api/auth/login', { method: 'POST', body: { email: ctx.cfg.adminEmail, password: 'wrong' } });
    assert.equal(bad.status, 401);
    const statuses = [];
    for (let i = 0; i < 6; i++) statuses.push((await call('/api/auth/login', { method: 'POST', body: { email: 'a@b.c', password: 'x' } })).status);
    assert.equal(statuses.at(-1), 429);
  }));

test('catalogue, detail, history and forecast endpoints', () =>
  withServer(ctx, async ({ call }) => {
    const token = await login(call, ctx).catch(() => null);
    // The login limiter above may have tripped for this IP; mint a session directly instead.
    const t = token ?? issueToken(ctx.db, { userId: 1, kind: 'session', name: 't', ttlHours: 1 }).token;
    const list = await call('/api/products?category=Laptops&sort=price_asc', { token: t });
    assert.equal(list.status, 200);
    assert.ok(list.body.products.length >= 5);
    const prices = list.body.products.map((p) => p.price);
    assert.deepEqual(prices, [...prices].sort((a, b) => a - b));
    const id = list.body.products[0].id;
    const detail = await call(`/api/products/${id}`, { token: t });
    assert.ok(detail.body.stats.min && detail.body.sources.length >= 1);
    const hist = await call(`/api/products/${id}/history?days=60`, { token: t });
    assert.ok(hist.body.dates.length <= 61 && hist.body.stores.length >= 1);
    const fc = await call(`/api/products/${id}/forecast`, { token: t });
    assert.equal(fc.body.points.length, 14);
    assert.ok(['insufficient', 'low', 'moderate'].includes(fc.body.reliability));
    assert.equal((await call('/api/products/99999', { token: t })).status, 404);
    assert.ok((await call('/api/overview', { token: t })).body.kpis.products >= list.body.products.length);
  }));

test('validation errors are 422 with details; unknown fields are dropped', () =>
  withServer(ctx, async ({ call }) => {
    const t = issueToken(ctx.db, { userId: 1, kind: 'session', name: 't', ttlHours: 1 }).token;
    const r = await call('/api/alert-rules', { method: 'POST', token: t, body: { type: 'nonsense' } });
    assert.equal(r.status, 422);
    assert.ok(r.body.error.details.length);
    const r2 = await call('/api/alert-rules', { method: 'POST', token: t, body: { type: 'target_price', productId: 1 } });
    assert.equal(r2.status, 422);
    const ok = await call('/api/alert-rules', { method: 'POST', token: t, body: { type: 'price_drop', productId: 1, threshold: 7, admin: true } });
    assert.equal(ok.status, 201);
    assert.equal(ok.body.threshold, 7);
  }));

test('roles: only admins may run collection or decide matches', () =>
  withServer(ctx, async ({ call }) => {
    const uid = Number(ctx.db.prepare("INSERT INTO users (email, password_hash, role, created_at) VALUES ('u@x.test', ?, 'user', 'now')").run(hashPassword('pw')).lastInsertRowid);
    const t = issueToken(ctx.db, { userId: uid, kind: 'session', name: 't', ttlHours: 1 }).token;
    assert.equal((await call('/api/collection/run', { method: 'POST', token: t, body: {} })).status, 403);
    assert.equal((await call('/api/mappings/1/confirm', { method: 'POST', token: t, body: {} })).status, 403);
    assert.equal((await call('/api/collection/status', { token: t })).status, 200);
  }));

test('users only see and change their own watchlists and rules', () =>
  withServer(ctx, async ({ call }) => {
    const mk = (email) => {
      const id = Number(ctx.db.prepare("INSERT INTO users (email, password_hash, role, created_at) VALUES (?, ?, 'user', 'now')").run(email, hashPassword('pw')).lastInsertRowid);
      return issueToken(ctx.db, { userId: id, kind: 'session', name: 't', ttlHours: 1 }).token;
    };
    const a = mk('a@x.test');
    const b = mk('b@x.test');
    const wl = (await call('/api/watchlists', { method: 'POST', token: a, body: { name: 'Mine' } })).body;
    assert.equal((await call(`/api/watchlists/${wl.id}/items/1`, { method: 'PUT', token: b })).status, 404);
    assert.equal((await call(`/api/watchlists/${wl.id}/items/1`, { method: 'PUT', token: a })).status, 200);
    const rule = (await call('/api/alert-rules', { method: 'POST', token: a, body: { type: 'price_drop', productId: 1 } })).body;
    assert.equal((await call(`/api/alert-rules/${rule.id}`, { method: 'DELETE', token: b })).status, 404);
    assert.equal((await call('/api/watchlists', { token: b })).body.watchlists.length, 0);
  }));

test('extension: lookup, track, match and idempotent re-track', () =>
  withServer(ctx, async ({ call }) => {
    const t = issueToken(ctx.db, { userId: 1, kind: 'api', name: 'ext' }).token;
    const known = ctx.market.catalog()[0];
    const gtin = ctx.db.prepare('SELECT gtin FROM products WHERE id = ?').get(known.id).gtin;
    const lookup = await call('/api/extension/lookup', { method: 'POST', token: t, body: { url: 'https://other.example/p/1', gtin: gtin ?? undefined } });
    assert.equal(lookup.status, 200);
    if (gtin) assert.equal(lookup.body.product.id, known.id);

    const page = { url: 'https://other.example/p/42?utm=1', title: 'Brand New Widget 9', brand: 'Widgetry', price: 19.99, currency: 'USD' };
    const first = await call('/api/extension/track', { method: 'POST', token: t, body: page });
    assert.equal(first.status, 201);
    assert.equal(first.body.outcome, 'created');
    const again = await call('/api/extension/track', { method: 'POST', token: t, body: { ...page, price: 17.5 } });
    assert.equal(again.status, 200);
    assert.equal(again.body.productId, first.body.productId);
    const after = await call('/api/extension/lookup', { method: 'POST', token: t, body: { url: 'https://other.example/p/42' } });
    assert.equal(after.body.tracked, true);
    assert.equal((await call('/api/extension/track', { method: 'POST', token: t, body: { ...page, currency: 'EUR' } })).status, 422);
    assert.equal((await call('/api/extension/track', { method: 'POST', token: t, body: { ...page, url: 'javascript:alert(1)' } })).status, 422);
    assert.equal((await call('/api/extension/track', { method: 'POST', token: t, body: { ...page, price: -1 } })).status, 422);
  }));

test('CORS allows extension origins only, and security headers are set', () =>
  withServer(ctx, async ({ base }) => {
    const ok = await fetch(`${base}/api/health`, { headers: { origin: 'chrome-extension://abcdef' } });
    assert.equal(ok.headers.get('access-control-allow-origin'), 'chrome-extension://abcdef');
    const evil = await fetch(`${base}/api/health`, { headers: { origin: 'https://evil.example' } });
    assert.equal(evil.headers.get('access-control-allow-origin'), null);
    const pre = await fetch(`${base}/api/extension/track`, { method: 'OPTIONS', headers: { origin: 'chrome-extension://abcdef' } });
    assert.equal(pre.status, 204);
    assert.equal(ok.headers.get('x-content-type-options'), 'nosniff');
    const page = await fetch(`${base}/`);
    assert.match(page.headers.get('content-security-policy'), /script-src 'self'/);
  }));

test('static serving cannot escape the web root; oversized bodies are refused', () =>
  withServer(ctx, async ({ base }) => {
    const r = await fetch(`${base}/..%2f..%2fpackage.json`);
    assert.ok([403, 404].includes(r.status) || !(await r.text()).includes('"name": "price-radar"'));
    const big = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'a'.repeat(100_000) }) });
    assert.equal(big.status, 413);
  }));

test('OpenAPI spec and docs page cover the routes', () =>
  withServer(ctx, async ({ call, base }) => {
    const spec = (await call('/api/openapi.json')).body;
    assert.equal(spec.openapi, '3.0.3');
    assert.ok(spec.paths['/api/products/{id}/forecast'].get);
    assert.ok(spec.paths['/api/auth/login'].post.requestBody);
    const docs = await fetch(`${base}/api/docs`);
    assert.match(await docs.text(), /PriceRadar API/);
  }));

test('demo storefronts are served and respect robots.txt', () =>
  withServer(ctx, async ({ base }) => {
    assert.match(await (await fetch(`${base}/demo/gridline/robots.txt`)).text(), /Crawl-delay/);
    const r = await fetch(`${base}/demo/lumen/products`);
    assert.equal(r.status, 200);
    assert.match(await r.text(), /application\/ld\+json|card/);
  }));
