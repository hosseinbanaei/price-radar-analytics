import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { connect } from 'node:net';
import { makeContext, withServer } from './helpers.mjs';
import { hashPassword, issueToken } from '../server/auth.mjs';

let ctx;
let token;
before(() => {
  ctx = makeContext();
  const userId = Number(ctx.db.prepare("INSERT INTO users (email, password_hash, role, created_at) VALUES ('a@b.test', ?, 'user', ?)").run(hashPassword('x'), new Date().toISOString()).lastInsertRowid);
  token = issueToken(ctx.db, { userId, kind: 'session', name: 't', ttlHours: 1 }).token;
});

// fetch() normalises these targets away, so they go over a raw socket.
const statusOf = (base, target) =>
  new Promise((resolve, reject) => {
    const { hostname, port } = new URL(base);
    let answer = '';
    const socket = connect(Number(port), hostname, () => socket.write(`GET ${target} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`));
    socket.on('data', (d) => (answer += d)).on('end', () => resolve(Number(answer.split(' ')[1]))).on('error', reject);
  });

test('odd request targets are answered and never end the process', () =>
  withServer(ctx, async ({ base }) => {
    assert.equal(await statusOf(base, '//'), 200);
    assert.equal(await statusOf(base, '//['), 200);
    assert.equal(await statusOf(base, '/%'), 400);
    assert.equal(await statusOf(base, ':x'), 400);
    assert.equal(await statusOf(base, '/..%2f..%2fpackage.json'), 404);
    assert.equal((await fetch(`${base}/api/health`)).status, 200);
  }));

test('an unparsable page address from the extension is a 422', () =>
  withServer(ctx, async ({ call }) => {
    const bad = 'http://[not-a-host';
    assert.equal((await call('/api/extension/lookup', { method: 'POST', token, body: { url: bad } })).status, 422);
    assert.equal((await call('/api/extension/track', { method: 'POST', token, body: { url: bad, title: 'Thing', price: 5 } })).status, 422);
  }));
