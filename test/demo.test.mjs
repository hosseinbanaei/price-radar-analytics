import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resetDemoIfStale } from '../server/demo/reset.mjs';
import { login, makeContext, withServer } from './helpers.mjs';

test('public demo: published account, capped clock, periodic re-seed, no webhook', async () => {
  const ctx = makeContext({ DEMO_MODE: '1', WEBHOOK_URL: 'https://hooks.example/x', SCHEDULER: 'off' });
  assert.equal(ctx.cfg.webhookUrl, '');
  assert.equal(await resetDemoIfStale(ctx, { historyDays: 20 }), true);
  assert.equal(await resetDemoIfStale(ctx), false);

  await withServer(ctx, async ({ call }) => {
    const { demo } = (await call('/api/demo')).body;
    assert.deepEqual([demo.email, demo.password], [ctx.cfg.adminEmail, 'test-password-123']);
    const token = await login(call, ctx);
    ctx.clock.advanceDays(30);
    assert.equal((await call('/api/demo/advance', { method: 'POST', body: {}, token })).status, 409);

    await call('/api/watchlists', { method: 'POST', body: { name: 'Visitor list' }, token });
    ctx.db.prepare("UPDATE settings SET value = 0 WHERE key = 'demo_seeded_at'").run();
    assert.equal(await resetDemoIfStale(ctx, { historyDays: 20 }), true);
    assert.equal(ctx.db.prepare("SELECT COUNT(*) AS n FROM watchlists WHERE name = 'Visitor list'").get().n, 0);
    assert.ok(ctx.db.prepare('SELECT COUNT(*) AS n FROM products').get().n > 0);
    assert.equal((await call('/api/me', { token })).status, 401);
  });
});

test('outside demo mode no account is published', async () => {
  await withServer(makeContext(), async ({ call }) => {
    assert.equal((await call('/api/demo')).body.demo, null);
  });
});
