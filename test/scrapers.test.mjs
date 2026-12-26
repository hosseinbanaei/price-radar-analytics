import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ADAPTERS } from '../server/collector/adapters/index.mjs';
import { validateRaw, RejectedError } from '../server/collector/pipeline.mjs';
import { createFetcher, parseRobots, robotsAllows, CollectError } from '../server/collector/fetcher.mjs';

const fx = (n) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8');
const store = { id: 1, currency: 'USD', base_url: 'http://shop.test/demo/lumen' };

test('lumen: listing links and pagination', () => {
  const r = ADAPTERS.lumen.parseListing(fx('lumen-listing.html'), 'http://shop.test/demo/lumen/products?page=1');
  assert.equal(r.urls.length, 12);
  assert.equal(r.urls[0], 'http://shop.test/demo/lumen/p/LM-0001');
  assert.equal(r.next, 'http://shop.test/demo/lumen/products?page=2');
});

test('lumen: JSON-LD product', () => {
  const r = ADAPTERS.lumen.parseProduct(fx('lumen-product.html'));
  assert.equal(r.sku, 'LM-0001');
  assert.equal(r.gtin, '5901234101370');
  assert.equal(r.brand, 'Kestrel');
  assert.equal(r.model, 'K14 Pro');
  assert.equal(r.price, 1167.99);
  assert.equal(r.currency, 'USD');
  assert.equal(r.available, true);
});

test('gridline: data attributes, with and without model and EAN', () => {
  const full = ADAPTERS.gridline.parseProduct(fx('gridline-product.html'));
  assert.deepEqual([full.sku, full.brand, full.model, full.price, full.available], ['GL100007', 'Kestrel', 'K14 Pro', 1160, true]);
  assert.equal(full.gtin, '5901234101370');
  const sparse = ADAPTERS.gridline.parseProduct(fx('gridline-product-sparse.html'));
  assert.equal(sparse.model, null);
  assert.equal(sparse.gtin, null);
  assert.ok(sparse.price > 0);
});

test('gridline: listing exposes the next page', () => {
  const r = ADAPTERS.gridline.parseListing(fx('gridline-listing.html'), 'http://shop.test/demo/gridline/shop?page=1');
  assert.equal(r.urls.length, 10);
  assert.match(r.next, /page=2$/);
});

test('voltpost: JSON listing cursor and product record', () => {
  const l = ADAPTERS.voltpost.parseListing(fx('voltpost-listing.json'), 'http://shop.test/demo/voltpost/api/products?cursor=0');
  assert.equal(l.urls.length, 15);
  assert.equal(l.next, 'http://shop.test/demo/voltpost/api/products?cursor=15');
  const p = ADAPTERS.voltpost.parseProduct(fx('voltpost-product.json'));
  assert.deepEqual([p.sku, p.model, p.price, p.attrs.color], ['vp_63z', 'K14 Pro', 1132.3, 'Graphite']);
});

test('a page without product data fails loudly instead of yielding junk', () => {
  assert.throws(() => ADAPTERS.lumen.parseProduct('<html><body>Sorry</body></html>'));
  assert.throws(() => ADAPTERS.gridline.parseProduct('<html></html>'));
});

test('validation rejects bad prices, currencies and missing identity', () => {
  const ok = ADAPTERS.lumen.parseProduct(fx('lumen-product.html'));
  assert.equal(validateRaw(ok, store).priceCents, 116799);
  for (const bad of [{ price: NaN }, { price: -5 }, { price: 0 }, { currency: 'EUR' }, { sku: '' }, { brand: '' }, { available: undefined }]) {
    assert.throws(() => validateRaw({ ...ok, ...bad }, store), RejectedError, JSON.stringify(bad));
  }
});

test('validation keeps list price only when it is above the price', () => {
  const ok = ADAPTERS.lumen.parseProduct(fx('lumen-product.html'));
  assert.equal(validateRaw({ ...ok, listPrice: 1.0 }, store).listPriceCents, null);
  assert.equal(validateRaw({ ...ok, listPrice: 2000 }, store).listPriceCents, 200000);
});

test('robots.txt: specific rules, longest match and crawl delay', () => {
  const r = parseRobots('User-agent: *\nCrawl-delay: 2\nDisallow: /cart\nAllow: /cart/public\n\nUser-agent: BadBot\nDisallow: /\n');
  assert.equal(r.crawlDelayMs, 2000);
  assert.equal(robotsAllows(r, '/cart/x'), false);
  assert.equal(robotsAllows(r, '/cart/public/y'), true);
  assert.equal(robotsAllows(r, '/products'), true);
});

test('fetcher refuses disallowed paths and does not retry access denial', async () => {
  const hits = [];
  const fetchImpl = async (url) => {
    hits.push(url);
    if (url.endsWith('/robots.txt')) return new Response('User-agent: *\nDisallow: /private\n');
    return new Response('nope', { status: 403 });
  };
  const f = createFetcher({ fetchImpl, userAgent: 'PriceRadarBot/1.0', sleep: async () => {} });
  await assert.rejects(f.get('http://s.test/private/x'), (e) => e.code === 'robots_disallowed');
  assert.ok(!hits.some((u) => u.includes('/private')));
  await assert.rejects(f.get('http://s.test/open'), (e) => e instanceof CollectError && e.code === 'access_denied' && !e.retryable);
  assert.equal(hits.filter((u) => u.endsWith('/open')).length, 1);
});

test('fetcher throttles requests to the same host', async () => {
  let t = 0;
  const waits = [];
  const f = createFetcher({
    fetchImpl: async (u) => new Response(u.endsWith('robots.txt') ? '' : 'ok'),
    userAgent: 'x', now: () => t, sleep: async (ms) => { waits.push(ms); t += ms; },
  });
  await f.get('http://s.test/a', { minDelayMs: 500 });
  await f.get('http://s.test/b', { minDelayMs: 500 });
  assert.deepEqual(waits, [500]);
});
