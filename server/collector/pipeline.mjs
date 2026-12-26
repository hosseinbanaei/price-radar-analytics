// Shared ingestion path: validate -> match -> append snapshot -> raise alerts.
import { tx } from '../db.mjs';
import { cleanGtin, matchListing } from '../matching.mjs';
import { bestState } from '../alerts.mjs';

export class RejectedError extends Error {}

const MAX_PRICE_CENTS = 100_000_000;

/** Returns a cleaned record or throws RejectedError with the reason. */
export function validateRaw(raw, store) {
  const fail = (m) => {
    throw new RejectedError(m);
  };
  const sku = String(raw.sku ?? '').trim();
  const title = String(raw.title ?? '').trim();
  const brand = String(raw.brand ?? '').trim();
  if (!sku || sku.length > 120) fail('missing or oversized SKU');
  if (!title || title.length > 300) fail('missing or oversized title');
  if (!brand) fail('missing brand');
  if (!Number.isFinite(raw.price) || raw.price <= 0) fail('invalid price');
  const price = Math.round(raw.price * 100);
  if (price > MAX_PRICE_CENTS) fail('price out of range');
  if (raw.currency !== store.currency) fail(`unexpected currency ${raw.currency}`);
  if (typeof raw.available !== 'boolean') fail('unknown availability');
  const list = Number.isFinite(raw.listPrice) && raw.listPrice > 0 ? Math.round(raw.listPrice * 100) : null;
  const image = typeof raw.image === 'string' && /^(\/[^/]|https?:\/\/)/.test(raw.image) ? raw.image : null;
  return {
    sku, title, brand,
    model: raw.model ? String(raw.model).trim() || null : null,
    gtin: cleanGtin(raw.gtin),
    category: raw.category ? String(raw.category).trim() : 'Uncategorized',
    priceCents: price,
    listPriceCents: list && list >= price ? list : null,
    available: raw.available,
    image,
    attrs: raw.attrs ?? {},
  };
}

function candidates(db) {
  const products = db.prepare('SELECT id, gtin, brand, model, name, attributes FROM products').all();
  const sources = db.prepare('SELECT product_id, store_id, sku FROM product_sources').all();
  const byProduct = new Map();
  for (const s of sources) (byProduct.get(s.product_id) ?? byProduct.set(s.product_id, []).get(s.product_id)).push({ storeId: s.store_id, sku: s.sku });
  return products.map((p) => ({ ...p, attrs: JSON.parse(p.attributes), sources: byProduct.get(p.id) ?? [] }));
}

export function createPipeline({ db, alerts }) {
  const q = {
    source: db.prepare('SELECT * FROM product_sources WHERE store_id = ? AND sku = ?'),
    insertProduct: db.prepare('INSERT INTO products (gtin, brand, model, name, category, image_url, attributes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'),
    insertSource: db.prepare(
      `INSERT INTO product_sources (product_id, store_id, sku, url, title, match_status, match_method, match_confidence, match_note, first_seen_at, last_seen_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ),
    snapshot: db.prepare(
      'INSERT OR IGNORE INTO price_snapshots (source_id, observed_at, price_cents, list_price_cents, currency, available, job_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ),
    touch: db.prepare(
      'UPDATE product_sources SET last_price_cents = ?, last_available = ?, last_observed_at = ?, last_seen_at = ?, active = 1, title = ?, url = ? WHERE id = ?',
    ),
  };

  /**
   * Stores one observation. Returns {outcome, sourceId, productId} where outcome is
   * 'created' (new listing), 'changed' (price or stock moved), 'unchanged', or 'duplicate'
   * (an observation for that exact instant already exists and was not stored again).
   */
  function ingest({ store, raw, url, jobId = null, observedAt }) {
    const rec = validateRaw(raw, store);
    const at = observedAt.toISOString();
    let result;
    let before;
    tx(db, () => {
      let source = q.source.get(store.id, rec.sku);
      let created = false;
      if (!source) {
        const m = matchListing(rec, candidates(db), store.id);
        let productId = m.productId;
        if (productId === null) {
          const gtinTaken = rec.gtin && db.prepare('SELECT 1 FROM products WHERE gtin = ?').get(rec.gtin);
          const attrs = JSON.stringify({ color: rec.attrs.color ?? null, spec: rec.attrs.spec ?? [] });
          productId = Number(q.insertProduct.run(gtinTaken ? null : rec.gtin, rec.brand, rec.model, rec.title, rec.category, rec.image, attrs, at).lastInsertRowid);
        }
        const id = Number(q.insertSource.run(productId, store.id, rec.sku, url, rec.title, m.status, m.method, m.confidence, m.note, at, at).lastInsertRowid);
        source = { id, product_id: productId, last_price_cents: null, last_available: null, match_status: m.status };
        created = true;
      } else if (source.last_price_cents && (rec.priceCents / source.last_price_cents < 0.2 || rec.priceCents / source.last_price_cents > 5)) {
        throw new RejectedError(`implausible price jump ${source.last_price_cents} -> ${rec.priceCents}`);
      }
      before = bestState(db, source.product_id);
      const inserted = q.snapshot.run(source.id, at, rec.priceCents, rec.listPriceCents, store.currency, rec.available ? 1 : 0, jobId).changes > 0;
      if (inserted) q.touch.run(rec.priceCents, rec.available ? 1 : 0, at, at, rec.title, url, source.id);
      const changed = source.last_price_cents !== rec.priceCents || source.last_available !== (rec.available ? 1 : 0);
      result = { outcome: created ? 'created' : !inserted ? 'duplicate' : changed ? 'changed' : 'unchanged', sourceId: source.id, productId: source.product_id, confirmed: source.match_status === 'confirmed' };
    });
    if (result.confirmed && (result.outcome === 'created' || result.outcome === 'changed')) {
      const after = bestState(db, result.productId);
      if (before.best !== after.best || before.anyAvailable !== after.anyAvailable) alerts?.onProductChange(result.productId, before, after);
    }
    return result;
  }

  return { ingest };
}
