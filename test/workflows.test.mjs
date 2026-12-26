import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { login, seededContext, withServer } from './helpers.mjs';
import { hashPassword, issueToken } from '../server/auth.mjs';

let ctx;
let other;
before(async () => {
  ctx = await seededContext({ LOGIN_RATE_LIMIT_PER_MIN: '50' });
  const userId = Number(ctx.db.prepare("INSERT INTO users (email, password_hash, role, created_at) VALUES ('viewer@priceradar.test', ?, 'user', ?)").run(hashPassword('x'), new Date().toISOString()).lastInsertRowid);
  other = issueToken(ctx.db, { userId, kind: 'session', name: 't', ttlHours: 1 }).token;
});

const session = (fn) => () => withServer(ctx, async ({ call }) => {
  const token = await login(call, ctx);
  const send = (method, path, body, as = token) => call(path, { method, body, token: as });
  await fn({ call, send });
});

test('watchlists: create, fill, remove and delete; other users cannot touch them', session(async ({ send }) => {
  const made = await send('POST', '/api/watchlists', { name: 'Kitchen' });
  assert.equal(made.status, 201);
  const id = made.body.id;
  assert.equal((await send('POST', '/api/watchlists', { name: 'Kitchen' })).status, 409);
  assert.equal((await send('PUT', `/api/watchlists/${id}/items/1`)).status, 200);
  assert.equal((await send('PUT', `/api/watchlists/${id}/items/99999`)).status, 404);
  const lists = (await send('GET', '/api/watchlists')).body.watchlists;
  assert.deepEqual(lists.find((l) => l.id === id).items.map((i) => i.id), [1]);
  assert.equal((await send('DELETE', `/api/watchlists/${id}`, undefined, other)).status, 404);
  assert.equal((await send('PUT', `/api/watchlists/${id}/items/2`, undefined, other)).status, 404);
  assert.equal((await send('DELETE', `/api/watchlists/${id}/items/1`)).status, 200);
  assert.equal((await send('DELETE', `/api/watchlists/${id}`)).status, 200);
}));

test('alert rules: update and delete belong to their owner and keep the creation limits', session(async ({ send }) => {
  const rule = (await send('POST', '/api/alert-rules', { type: 'price_drop', productId: 1 })).body;
  assert.equal(rule.threshold, 5);
  assert.equal((await send('PATCH', `/api/alert-rules/${rule.id}`, { threshold: 95 })).status, 422);
  assert.equal((await send('PATCH', `/api/alert-rules/${rule.id}`, { enabled: false })).body.enabled, false);
  assert.equal((await send('PATCH', `/api/alert-rules/${rule.id}`, { enabled: true }, other)).status, 404);
  assert.equal((await send('DELETE', `/api/alert-rules/${rule.id}`, undefined, other)).status, 404);
  assert.equal((await send('DELETE', `/api/alert-rules/${rule.id}`)).status, 200);
  assert.equal((await send('POST', '/api/notifications/read', {})).status, 200);
  assert.equal((await send('GET', '/api/notifications')).body.unread, 0);
}));

test('API tokens: shown once, listed without the secret, revoked', session(async ({ send, call }) => {
  const made = (await send('POST', '/api/tokens', { name: 'ext' })).body;
  assert.match(made.token, /^pr_/);
  const listed = (await send('GET', '/api/tokens')).body.tokens;
  assert.equal(JSON.stringify(listed).includes(made.token), false);
  assert.equal((await call('/api/me', { token: made.token })).status, 200);
  assert.equal((await send('DELETE', `/api/tokens/${made.id}`, undefined, other)).status, 404);
  assert.equal((await send('DELETE', `/api/tokens/${made.id}`)).status, 200);
  assert.equal((await call('/api/me', { token: made.token })).status, 401);
}));

test('operator actions are admin only', session(async ({ send }) => {
  assert.equal((await send('POST', '/api/collection/run', {}, other)).status, 403);
  assert.equal((await send('POST', '/api/demo/advance', {}, other)).status, 403);
  assert.equal((await send('POST', '/api/mappings/1/confirm', {}, other)).status, 403);
}));

test('review queue: confirm and reject', session(async ({ send }) => {
  const queue = (await send('GET', '/api/mappings/review')).body.items;
  assert.ok(queue.length >= 2, 'the seeded demo leaves listings for review');
  assert.equal((await send('POST', `/api/mappings/${queue[0].id}/confirm`, {})).status, 200);
  assert.equal((await send('POST', `/api/mappings/${queue[0].id}/confirm`, {})).status, 404);
  assert.equal((await send('POST', `/api/mappings/${queue[1].id}/reject`, {})).status, 200);
  assert.equal((await send('GET', '/api/mappings/review')).body.items.length, queue.length - 2);
}));

test('collection status, demo day and capture from the extension', session(async ({ send }) => {
  const before = (await send('GET', '/api/me')).body.demoDate;
  const after = (await send('POST', '/api/demo/advance', {})).body.demoDate;
  assert.ok(after > before);
  const status = (await send('GET', '/api/collection/status')).body;
  assert.ok(status.stores.every((s) => s.openJobs === 0 && s.successRate === 100));
  assert.ok((await send('GET', '/api/collection/jobs?limit=2')).body.jobs.length === 2);
  const capture = { url: 'https://shop.example.test/p/1', title: 'Acme Kettle 2', price: 30, brand: 'Acme' };
  const added = await send('POST', '/api/extension/track', capture);
  assert.equal(added.status, 201);
  assert.equal((await send('POST', '/api/extension/track', { ...capture, currency: 'EUR' })).status, 422);
  const found = (await send('POST', '/api/extension/lookup', { url: capture.url })).body;
  assert.equal(found.product.id, added.body.productId);
  assert.equal(found.tracked, true);
}));
