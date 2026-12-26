import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { seededContext } from './helpers.mjs';
import { RejectedError } from '../server/collector/pipeline.mjs';
import { CATALOG } from '../server/demo/catalog.mjs';

let ctx;
before(async () => {
  ctx = await seededContext();
});

const one = (sql, ...a) => ctx.db.prepare(sql).get(...a);
const raw = (o = {}) => ({ sku: 'T-1', title: 'Test Gadget 3000 Black', brand: 'Testco', model: 'G3000', gtin: null, category: 'Gadgets', price: 100, listPrice: null, currency: 'USD', available: true, image: null, attrs: {}, ...o });
const lumen = () => one("SELECT * FROM stores WHERE slug = 'lumen'");

test('seeding discovers one product per catalogue item without wrong merges', () => {
  assert.equal(one('SELECT COUNT(*) AS n FROM products').n, CATALOG.length);
  const sizes = ctx.db.prepare('SELECT product_id, COUNT(*) AS n FROM product_sources GROUP BY product_id').all();
  assert.ok(sizes.every((s) => s.n <= 3), 'at most one listing per store per product');
  assert.ok(one("SELECT COUNT(*) AS n FROM product_sources WHERE match_status = 'review'").n >= 1);
  const h9 = ctx.db.prepare("SELECT id FROM products WHERE brand = 'Halcyon' AND model = 'H9'").all();
  assert.ok(h9.length >= 2, '128GB and 256GB stay separate');
});

test('history is rich enough for charts and forecasts', () => {
  const p = ctx.market.product(1);
  assert.ok(p.dates.length >= 150);
  assert.ok(one('SELECT COUNT(*) AS n FROM price_snapshots').n > 10000);
});

test('snapshots are append-only', () => {
  assert.throws(() => ctx.db.prepare('UPDATE price_snapshots SET price_cents = 1 WHERE id = 1').run(), /append-only/);
});

test('a repeated observation is stored once', () => {
  const at = new Date('2030-01-01T00:00:00Z');
  const a = ctx.pipeline.ingest({ store: lumen(), raw: raw(), url: 'http://x/t1', observedAt: at });
  const b = ctx.pipeline.ingest({ store: lumen(), raw: raw(), url: 'http://x/t1', observedAt: at });
  assert.equal(a.outcome, 'created');
  assert.equal(b.outcome, 'duplicate');
  assert.equal(one('SELECT COUNT(*) AS n FROM price_snapshots WHERE source_id = ?', a.sourceId).n, 1);
});

test('an unchanged price on a later day still adds an observation', () => {
  const r = ctx.pipeline.ingest({ store: lumen(), raw: raw(), url: 'http://x/t1', observedAt: new Date('2030-01-02T00:00:00Z') });
  assert.equal(r.outcome, 'unchanged');
  assert.equal(one('SELECT COUNT(*) AS n FROM price_snapshots WHERE source_id = ?', r.sourceId).n, 2);
});

test('implausible price jumps are rejected, not stored', () => {
  const before = one('SELECT COUNT(*) AS n FROM price_snapshots').n;
  assert.throws(() => ctx.pipeline.ingest({ store: lumen(), raw: raw({ price: 5 }), url: 'http://x/t1', observedAt: new Date('2030-01-03T00:00:00Z') }), RejectedError);
  assert.equal(one('SELECT COUNT(*) AS n FROM price_snapshots').n, before);
});

test('listings in review stay out of price statistics', () => {
  const r = one("SELECT ps.id, ps.product_id FROM product_sources ps WHERE ps.match_status = 'review' LIMIT 1");
  const hist = ctx.market.history(r.product_id, 30);
  assert.ok(!hist.stores.some((s) => s.sourceId === r.id));
  assert.ok(one('SELECT COUNT(*) AS n FROM price_snapshots WHERE source_id = ?', r.id).n > 100, 'observations are still recorded');
});

test('alerts: price drop, target, back in stock, with cooldown', () => {
  const uid = one('SELECT id FROM users').id;
  const store = lumen();
  const src = one("SELECT ps.*, p.id AS pid FROM product_sources ps JOIN products p ON p.id = ps.product_id WHERE ps.store_id = ? AND ps.match_status = 'confirmed' AND ps.last_available = 1 LIMIT 1", store.id);
  const rule = ctx.db.prepare('INSERT INTO alert_rules (user_id, product_id, type, threshold, cooldown_hours, created_at) VALUES (?, ?, ?, ?, 12, ?)');
  const dropRule = Number(rule.run(uid, src.pid, 'price_drop', 5, 'now').lastInsertRowid);
  rule.run(uid, src.pid, 'target_price', 1, 'now');
  const prev = src.last_price_cents / 100;
  const feed = () => ctx.db.prepare('SELECT type FROM notifications WHERE product_id = ? ORDER BY id').all(src.pid).map((n) => n.type);
  const base = feed().length;
  const sibling = ctx.market.confirmedSources(ctx.market.product(src.pid)).filter((s) => s.id !== src.id && s.available);
  const others = sibling.length ? Math.min(...sibling.map((s) => s.price)) / 100 : Infinity;
  const newPrice = Math.min(prev, others) * 0.8;
  const raw2 = { sku: src.sku, title: src.title, brand: 'X', price: newPrice, currency: 'USD', available: true, category: 'x', attrs: {} };
  const brand = one('SELECT brand FROM products WHERE id = ?', src.pid).brand;
  ctx.pipeline.ingest({ store, raw: { ...raw2, brand }, url: src.url, observedAt: new Date('2031-01-01T00:00:00Z') });
  assert.ok(feed().slice(base).includes('price_drop'), 'drop fired');
  // a further drop inside the cooldown does not notify again
  ctx.pipeline.ingest({ store, raw: { ...raw2, brand, price: newPrice * 0.8 }, url: src.url, observedAt: new Date('2031-01-02T00:00:00Z') });
  assert.equal(one('SELECT COUNT(*) AS n FROM notifications WHERE rule_id = ?', dropRule).n, 1);
  // target price: drop below $1 is rejected as implausible, so verify through the alerts API directly
  const fired = ctx.alerts.onProductChange(src.pid, { best: 500, anyAvailable: true, store: 'S' }, { best: 90, anyAvailable: true, store: 'S' });
  assert.ok(fired >= 1);
  assert.ok(feed().includes('target_price'));
  // back in stock
  ctx.db.prepare('INSERT INTO alert_rules (user_id, product_id, type, cooldown_hours, created_at) VALUES (?, ?, ?, 0, ?)').run(uid, src.pid, 'back_in_stock', 'now');
  ctx.alerts.onProductChange(src.pid, { best: null, anyAvailable: false, store: null }, { best: 100, anyAvailable: true, store: 'S' });
  assert.ok(feed().includes('back_in_stock'));
});

test('collection retries with backoff and ends dead when the store keeps failing', async () => {
  ctx.demo.setFailureRate(1);
  const store = lumen();
  const id = ctx.collector.enqueue(store.id, 'refresh', 'test');
  await ctx.collector.drain();
  const job = one('SELECT * FROM collection_jobs WHERE id = ?', id);
  assert.equal(job.status, 'dead');
  assert.equal(job.attempts, job.max_attempts);
  ctx.demo.setFailureRate(0);
  const ok = ctx.collector.enqueue(store.id, 'refresh', 'test');
  await ctx.collector.drain();
  assert.equal(one('SELECT status FROM collection_jobs WHERE id = ?', ok).status, 'succeeded');
});

test('jobs left running by a crash are re-queued', () => {
  const id = ctx.collector.enqueue(lumen().id, 'refresh', 'test');
  ctx.db.prepare("UPDATE collection_jobs SET status = 'running' WHERE id = ?").run(id);
  assert.ok(ctx.collector.recoverStale() >= 1);
  assert.equal(one('SELECT status FROM collection_jobs WHERE id = ?', id).status, 'queued');
  ctx.db.prepare("UPDATE collection_jobs SET status = 'failed' WHERE id = ?").run(id);
});

test('advancing the demo day collects the next day of prices', async () => {
  const before = one('SELECT COUNT(*) AS n FROM price_snapshots').n;
  ctx.clock.advanceDays(1);
  for (const s of ctx.db.prepare('SELECT id FROM stores WHERE enabled = 1').all()) ctx.collector.enqueue(s.id, 'refresh', 'demo');
  await ctx.collector.drain();
  assert.ok(one('SELECT COUNT(*) AS n FROM price_snapshots').n > before + 50);
});

test('forecast for a seeded product is evaluated and labelled', async () => {
  const { forecast } = await import('../server/forecast/index.mjs');
  const f = forecast(ctx.market.forecastSeries(1));
  assert.ok(['low', 'moderate'].includes(f.reliability));
  assert.equal(f.points.length, 14);
  assert.ok(f.evaluation.origins >= 4);
});
