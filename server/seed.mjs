import { randomBytes } from 'node:crypto';
import { tx, setSetting } from './db.mjs';
import { addDays, isoDay } from './clock.mjs';
import { hashPassword } from './auth.mjs';
import { CATALOG } from './demo/catalog.mjs';
import { STORES, marketState, skuFor } from './demo/simulate.mjs';

/**
 * Creates the admin user, the demo stores, discovers every listing through the real
 * collection pipeline, backfills daily history from the storefront simulation, and
 * adds example watchlists and alert rules. Refuses to run on a populated database.
 */
export async function seedDatabase(ctx, { historyDays = 150 } = {}) {
  const { db, cfg, clock, collector, market, demo } = ctx;
  if (db.prepare('SELECT 1 FROM stores LIMIT 1').get()) throw new Error('Database already seeded; delete the database file to start over.');
  const now = clock.now();

  const generatedPassword = cfg.adminPassword ? null : randomBytes(9).toString('base64url');
  const adminId = Number(
    db.prepare("INSERT INTO users (email, password_hash, role, created_at) VALUES (?, ?, 'admin', ?)").run(cfg.adminEmail.toLowerCase(), hashPassword(cfg.adminPassword || generatedPassword), now.toISOString()).lastInsertRowid,
  );

  const addStore = db.prepare('INSERT INTO stores (slug, name, base_url, adapter, currency, crawl_delay_ms) VALUES (?, ?, ?, ?, ?, ?)');
  for (const st of Object.values(STORES)) addStore.run(st.slug, st.name, `${cfg.demoStoresBaseUrl}/${st.slug}`, st.adapter, 'USD', 40);
  setSetting(db, 'sim_origin', addDays(isoDay(now), -historyDays));

  for (const st of db.prepare('SELECT id FROM stores ORDER BY id').all()) collector.enqueue(st.id, 'discover', 'seed');
  await collector.drain();
  const failed = db.prepare("SELECT COUNT(*) AS n FROM collection_jobs WHERE status != 'succeeded'").get().n;
  if (failed) throw new Error(`${failed} seed discovery job(s) did not succeed`);

  // Backfill: one 06:00 UTC observation per day before today, from the same simulation the storefronts use.
  const bySku = new Map(CATALOG.flatMap((p) => Object.keys(STORES).map((slug) => [`${slug}/${skuFor(slug, p)}`, p])));
  const origin = db.prepare("SELECT value FROM settings WHERE key = 'sim_origin'").get().value;
  const today = demo.dayIndex();
  const insert = db.prepare('INSERT OR IGNORE INTO price_snapshots (source_id, observed_at, price_cents, list_price_cents, currency, available) VALUES (?, ?, ?, ?, ?, ?)');
  const sources = db.prepare('SELECT ps.id, ps.sku, st.slug FROM product_sources ps JOIN stores st ON st.id = ps.store_id').all();
  tx(db, () => {
    for (const src of sources) {
      const p = bySku.get(`${src.slug}/${src.sku}`);
      for (let day = 0; day < today; day++) {
        const m = marketState(src.slug, p, day);
        insert.run(src.id, `${addDays(origin, day)}T06:00:00.000Z`, Math.round(m.price * 100), m.listPrice > m.price ? Math.round(m.listPrice * 100) : null, 'USD', m.available ? 1 : 0);
      }
    }
  });

  // Example workspace for the admin.
  const find = (i) => {
    const p = CATALOG[i];
    return (db.prepare('SELECT id FROM products WHERE gtin = ?').get(p.gtin) ?? db.prepare('SELECT id FROM products WHERE brand = ? AND model = ? ORDER BY id').get(p.brand, p.model))?.id;
  };
  const stamp = clock.now().toISOString();
  const lists = { 'Next laptop': [0, 3, 5], 'Desk setup': [18, 23, 12], 'Phone upgrade': [7, 10] };
  for (const [name, idx] of Object.entries(lists)) {
    const wid = Number(db.prepare('INSERT INTO watchlists (user_id, name, created_at) VALUES (?, ?, ?)').run(adminId, name, stamp).lastInsertRowid);
    for (const i of idx) {
      const pid = find(i);
      if (pid) db.prepare('INSERT OR IGNORE INTO watchlist_items (watchlist_id, product_id, added_at) VALUES (?, ?, ?)').run(wid, pid, stamp);
    }
  }
  const rule = db.prepare('INSERT INTO alert_rules (user_id, product_id, category, type, threshold, cooldown_hours, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const slate = market.product(find(3));
  rule.run(adminId, find(0), null, 'price_drop', 5, 12, stamp);
  if (slate?.stats.current) rule.run(adminId, slate.id, null, 'target_price', Math.floor((slate.stats.current * 0.93) / 100), 12, stamp);
  rule.run(adminId, find(7), null, 'back_in_stock', null, 12, stamp);
  rule.run(adminId, find(18), null, 'price_increase', 8, 12, stamp);
  rule.run(adminId, null, 'Laptops', 'market_move', 4, 48, stamp);
  rule.run(adminId, null, null, 'price_drop', 10, 12, stamp);

  // Opening notifications derived from real data: record lows among tracked products.
  const tracked = db.prepare('SELECT DISTINCT wi.product_id AS id FROM watchlist_items wi').all().map((r) => market.product(r.id)).filter(Boolean);
  for (const p of tracked.filter((x) => x.stats.atLow).slice(0, 3)) {
    db.prepare("INSERT INTO notifications (user_id, product_id, type, title, body, created_at) VALUES (?, ?, 'price_drop', ?, ?, ?)")
      .run(adminId, p.id, `Record low: ${p.name}`, `Now $${(p.stats.current / 100).toFixed(2)}, the lowest price seen in ${p.stats.days} days of tracking.`, stamp);
  }

  return {
    adminEmail: cfg.adminEmail,
    generatedPassword,
    products: db.prepare('SELECT COUNT(*) AS n FROM products').get().n,
    sources: db.prepare('SELECT COUNT(*) AS n FROM product_sources').get().n,
    snapshots: db.prepare('SELECT COUNT(*) AS n FROM price_snapshots').get().n,
  };
}
