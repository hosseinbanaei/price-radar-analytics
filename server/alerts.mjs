import { createHmac } from 'node:crypto';

const dollars = (cents) => `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Best (lowest) price among in-stock, confirmed listings of a product. */
export function bestState(db, productId) {
  const rows = db
    .prepare(
      `SELECT ps.last_price_cents AS price, ps.last_available AS available, st.name AS store
       FROM product_sources ps JOIN stores st ON st.id = ps.store_id
       WHERE ps.product_id = ? AND ps.match_status = 'confirmed' AND ps.active = 1 AND ps.last_price_cents IS NOT NULL`,
    )
    .all(productId);
  const inStock = rows.filter((r) => r.available === 1).sort((a, b) => a.price - b.price);
  return { best: inStock[0]?.price ?? null, store: inStock[0]?.store ?? null, anyAvailable: inStock.length > 0 };
}

/** Optional outbound adapter. Receives every in-app notification as a signed JSON POST. */
export function createWebhookNotifier({ url, secret, fetchImpl = fetch, log }) {
  return {
    name: 'webhook',
    async send(n) {
      const body = JSON.stringify(n);
      const sig = createHmac('sha256', secret || '').update(body).digest('hex');
      const res = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-priceradar-signature': `sha256=${sig}` }, body, signal: AbortSignal.timeout(5000) });
      if (!res.ok) log?.warn('webhook rejected', { status: res.status });
    },
  };
}

export function createAlerts({ db, clock, log, notifiers = [] }) {
  const ruleScope = `r.enabled = 1 AND (r.product_id = @pid OR (r.product_id IS NULL AND r.category IS NULL AND EXISTS (
      SELECT 1 FROM watchlist_items wi JOIN watchlists w ON w.id = wi.watchlist_id WHERE w.user_id = r.user_id AND wi.product_id = @pid)))`;

  function fire(rule, product, { title, body, payload }) {
    const now = clock.now();
    if (rule.last_fired_at && Date.parse(rule.last_fired_at) + rule.cooldown_hours * 3_600_000 > now.getTime()) return false;
    const createdAt = now.toISOString();
    const info = db
      .prepare('INSERT INTO notifications (user_id, rule_id, product_id, type, title, body, payload, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(rule.user_id, rule.id, product?.id ?? null, rule.type, title, body, JSON.stringify(payload ?? {}), createdAt);
    db.prepare('UPDATE alert_rules SET last_fired_at = ? WHERE id = ?').run(createdAt, rule.id);
    const n = { id: Number(info.lastInsertRowid), userId: rule.user_id, type: rule.type, title, body, productId: product?.id ?? null, createdAt };
    for (const notifier of notifiers) notifier.send(n).catch((err) => log?.warn('notifier failed', { notifier: notifier.name, error: err.message }));
    return true;
  }

  return {
    /** Called by the pipeline after a snapshot changed a product's best price or stock. */
    onProductChange(productId, before, after) {
      const product = db.prepare('SELECT id, name FROM products WHERE id = ?').get(productId);
      if (!product) return 0;
      const rules = db.prepare(`SELECT r.* FROM alert_rules r WHERE ${ruleScope}`).all({ pid: productId });
      let fired = 0;
      const pct = before.best && after.best ? ((after.best - before.best) / before.best) * 100 : null;
      for (const r of rules) {
        let msg = null;
        if (r.type === 'price_drop' && pct !== null && pct <= -(r.threshold ?? 5)) {
          msg = { title: `Price drop: ${product.name}`, body: `Best price fell ${Math.abs(pct).toFixed(1)}% to ${dollars(after.best)} (was ${dollars(before.best)}) at ${after.store}.` };
        } else if (r.type === 'price_increase' && pct !== null && pct >= (r.threshold ?? 5)) {
          msg = { title: `Price increase: ${product.name}`, body: `Best price rose ${pct.toFixed(1)}% to ${dollars(after.best)} (was ${dollars(before.best)}) at ${after.store}.` };
        } else if (r.type === 'target_price' && after.best !== null && r.threshold != null && after.best <= Math.round(r.threshold * 100) && (before.best === null || before.best > Math.round(r.threshold * 100))) {
          msg = { title: `Target reached: ${product.name}`, body: `${dollars(after.best)} at ${after.store} is at or below your target of ${dollars(Math.round(r.threshold * 100))}.` };
        } else if (r.type === 'back_in_stock' && !before.anyAvailable && after.anyAvailable) {
          msg = { title: `Back in stock: ${product.name}`, body: `Available again from ${dollars(after.best)} at ${after.store}.` };
        }
        if (msg && fire(r, product, { ...msg, payload: { before: before.best, after: after.best, store: after.store } })) fired += 1;
      }
      return fired;
    },

    /** moves: [{category, changePct}] over the comparison window. */
    onMarketMoves(moves, windowDays = 7) {
      let fired = 0;
      const rules = db.prepare("SELECT * FROM alert_rules WHERE enabled = 1 AND type = 'market_move'").all();
      for (const r of rules) {
        for (const m of moves) {
          if (r.category && r.category !== m.category) continue;
          if (Math.abs(m.changePct) < (r.threshold ?? 5)) continue;
          const dir = m.changePct < 0 ? 'fell' : 'rose';
          if (fire(r, null, { title: `Market move: ${m.category}`, body: `The ${m.category} price index ${dir} ${Math.abs(m.changePct).toFixed(1)}% over ${windowDays} days.`, payload: m })) fired += 1;
        }
      }
      return fired;
    },
  };
}
