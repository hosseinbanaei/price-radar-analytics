import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanGtin, conflict, fingerprint, matchListing } from '../server/matching.mjs';

const product = (o) => ({ id: 1, gtin: null, brand: 'Kestrel', model: 'K14 Pro', name: 'Kestrel K14 Pro 14-inch Laptop 16GB RAM 512GB SSD, Graphite', attrs: {}, sources: [], ...o });
const raw = (o) => ({ sku: 'X1', title: 'KESTREL K14-PRO 14" 16GB/512GB Graphite', brand: 'Kestrel', model: null, gtin: null, attrs: {}, ...o });

test('cleanGtin verifies the check digit', () => {
  assert.equal(cleanGtin('5901234123457'), '05901234123457');
  assert.equal(cleanGtin('5901234123458'), null);
  assert.equal(cleanGtin('abc'), null);
});

test('a GTIN match is confirmed even when the title omits specs', () => {
  const p = product({ gtin: '05901234123457' });
  const r = matchListing(raw({ gtin: '5901234123457', title: 'Kestrel laptop' }), [p], 2);
  assert.deepEqual([r.productId, r.status, r.method], [1, 'confirmed', 'gtin']);
});

test('a GTIN match with a different brand goes to review', () => {
  const r = matchListing(raw({ gtin: '5901234123457', brand: 'Orbis' }), [product({ gtin: '05901234123457' })], 2);
  assert.equal(r.status, 'review');
});

test('exact model match with compatible attributes is confirmed', () => {
  const r = matchListing(raw({ model: 'K14 Pro' }), [product()], 2);
  assert.deepEqual([r.productId, r.status, r.method], [1, 'confirmed', 'model']);
});

test('Pro and Pro Max are never merged', () => {
  const r = matchListing(raw({ title: 'Kestrel K14 Pro Max 14-inch Laptop 16GB 512GB Graphite', model: 'K14 Pro Max' }), [product()], 2);
  assert.equal(r.productId, null);
  assert.equal(r.method, 'new');
});

test('different storage tiers are different products', () => {
  const a = fingerprint({ title: 'Halcyon H9 Smartphone 128GB, Midnight', brand: 'Halcyon' });
  const b = fingerprint({ title: 'HALCYON H9 256GB Midnight', brand: 'Halcyon' });
  assert.equal(conflict(a, b), 'specifications differ');
});

test('different colours are different products', () => {
  const a = fingerprint({ title: 'Sonar S1 Wireless Headphones, Black', brand: 'Sonar' });
  const b = fingerprint({ title: 'Sonar S1 Wireless Headphones, Ivory', brand: 'Sonar' });
  assert.equal(conflict(a, b), 'colour differs');
});

test('an accessory is not the device', () => {
  const r = matchListing(raw({ title: 'Kestrel K14 Pro Charger 65W', model: 'K14 Pro Charger' }), [product()], 2);
  assert.equal(r.productId, null);
});

test('title similarity alone only proposes a match for review', () => {
  const r = matchListing(raw(), [product()], 2);
  assert.deepEqual([r.productId, r.status, r.method], [1, 'review', 'fuzzy']);
});

test('a second SKU from the same store is flagged instead of double counted', () => {
  const p = product({ sources: [{ storeId: 2, sku: 'OTHER' }] });
  const r = matchListing(raw({ model: 'K14 Pro' }), [p], 2);
  assert.equal(r.status, 'review');
});

test('a colour word inside the model name is not mistaken for colour', () => {
  const fp = fingerprint({ title: 'Orbis Slate 13 13-inch Laptop 16GB RAM 512GB SSD, Sand', brand: 'Orbis' });
  assert.equal(fp.color, 'sand');
  assert.ok(fp.core.has('slate') && fp.core.has('13'));
});
