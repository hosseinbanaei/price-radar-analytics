import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { extractProduct } from '../extension/lib/extract.js';
import { collectSignals } from '../extension/lib/collect.js';
import { ApiError, call, normalizeServer } from '../extension/lib/api.js';

const fx = (n) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8');

/** Builds the signals the page collector would produce, from fixture HTML, using a tiny fake DOM. */
function signalsFrom(html, url) {
  const attr = (s, n) => new RegExp(`${n}="([^"]*)"`).exec(s)?.[1];
  const doc = {
    title: /<title>([^<]*)/.exec(html)?.[1] ?? '',
    querySelector: (sel) => (sel === 'h1' ? { textContent: /<h1[^>]*>([^<]*)/.exec(html)?.[1] ?? '' } : sel.includes('Product') ? (html.includes('schema.org/Product') ? { querySelectorAll: () => [...html.matchAll(/<(\w+)([^>]*itemprop="[^"]*"[^>]*)>([^<]*)/g)].map((m) => ({ getAttribute: (n) => attr(m[2], n) ?? null, textContent: m[3] })) } : null) : null),
    querySelectorAll: (sel) =>
      sel.startsWith('script') ? [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => ({ textContent: m[1] }))
      : [...html.matchAll(/<meta ([^>]*)>/g)].map((m) => ({ getAttribute: (n) => attr(m[1], n) ?? null, content: attr(m[1], 'content') })),
  };
  globalThis.document = doc;
  globalThis.location = { href: url };
  try {
    return collectSignals();
  } finally {
    delete globalThis.document;
    delete globalThis.location;
  }
}

test('JSON-LD page: full product', () => {
  const r = extractProduct(signalsFrom(fx('lumen-product.html'), 'https://lumen.test/p/LM-0001'));
  assert.equal(r.found, true);
  assert.equal(r.source, 'json-ld');
  assert.deepEqual([r.product.price, r.product.currency, r.product.brand, r.product.model, r.product.gtin, r.product.available], [1167.99, 'USD', 'Kestrel', 'K14 Pro', '5901234101370', true]);
  assert.equal(r.product.image, 'https://lumen.test/demo/img/1.svg');
});

test('microdata page', () => {
  const r = extractProduct(signalsFrom(fx('gridline-product.html'), 'https://gridline.test/item/GL100007'));
  assert.equal(r.found, true);
  assert.equal(r.source, 'microdata');
  assert.equal(r.product.price, 1160);
});

test('Open Graph product page', () => {
  const r = extractProduct(signalsFrom(fx('voltpost-page.html'), 'https://voltpost.test/product/vp_63z'));
  assert.equal(r.source, 'open-graph');
  assert.equal(r.product.price, 1132.3);
  assert.equal(r.product.brand, 'Kestrel');
});

test('a page without a priced product is reported, not guessed', () => {
  const r = extractProduct({ url: 'https://x.test', title: 'Blog', jsonLd: [{ '@type': 'Article' }], meta: { 'og:title': 'Post' }, micro: {} });
  assert.equal(r.found, false);
  assert.equal(r.product, null);
});

test('out of stock, aggregate offers, EU number formats and missing currency', () => {
  const r = extractProduct({ url: 'https://x.test/p', jsonLd: [{ '@type': 'Product', name: 'Thing', offers: { '@type': 'AggregateOffer', lowPrice: '1.299,00', availability: 'https://schema.org/OutOfStock' } }], meta: {}, micro: {} });
  assert.equal(r.product.price, 1299);
  assert.equal(r.product.available, false);
  assert.equal(r.product.currency, 'USD');
  assert.ok(r.problems.some((p) => /Currency/.test(p)));
});

test('server URL must be https unless local', () => {
  assert.equal(normalizeServer('https://radar.example.com/path'), 'https://radar.example.com');
  assert.equal(normalizeServer('http://localhost:8787'), 'http://localhost:8787');
  assert.throws(() => normalizeServer('http://radar.example.com'));
  assert.throws(() => normalizeServer('javascript:alert(1)'));
  assert.throws(() => normalizeServer('not a url'));
});

test('API client maps failures to clear errors', async () => {
  const cfg = { server: 'https://r.test', token: 't' };
  const res = (status, body) => async () => new Response(JSON.stringify(body), { status });
  await assert.rejects(call(cfg, '/me', null, res(401, {})), (e) => e instanceof ApiError && e.kind === 'auth');
  await assert.rejects(call(cfg, '/x', { a: 1 }, res(422, { error: { details: [{ path: 'price', message: 'must be >= 0.01' }] } })), (e) => e.kind === 'validation' && /price/.test(e.message));
  await assert.rejects(call(cfg, '/me', null, async () => { throw new TypeError('fetch failed'); }), (e) => e.kind === 'network');
  const sent = [];
  await call(cfg, '/me', null, async (u, o) => (sent.push([u, o.headers.authorization]), new Response('{}')));
  assert.deepEqual(sent[0], ['https://r.test/api/me', 'Bearer t']);
});
