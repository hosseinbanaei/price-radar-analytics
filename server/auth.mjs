import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

export function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, 32);
  return `scrypt$${salt.toString('base64url')}$${hash.toString('base64url')}`;
}

export function verifyPassword(password, stored) {
  const [scheme, salt, hash] = String(stored).split('$');
  if (scheme !== 'scrypt' || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64url');
  const actual = scryptSync(password, Buffer.from(salt, 'base64url'), expected.length);
  return timingSafeEqual(actual, expected);
}

const sha256 = (v) => createHash('sha256').update(v).digest('hex');

/** Creates a token; only its hash is stored. The plaintext is returned once. */
export function issueToken(db, { userId, kind, name, ttlHours = null, now = new Date() }) {
  const plain = (kind === 'api' ? 'pr_' : 'ps_') + randomBytes(32).toString('base64url');
  const expires = ttlHours ? new Date(now.getTime() + ttlHours * 3_600_000).toISOString() : null;
  const info = db
    .prepare('INSERT INTO tokens (user_id, kind, name, token_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(userId, kind, name, sha256(plain), now.toISOString(), expires);
  return { id: Number(info.lastInsertRowid), token: plain, expiresAt: expires };
}

export function authenticate(db, header, now = new Date()) {
  const m = /^Bearer (\S+)$/.exec(header || '');
  if (!m) return null;
  const row = db
    .prepare(
      `SELECT t.id AS token_id, t.kind, t.expires_at, u.id, u.email, u.role
       FROM tokens t JOIN users u ON u.id = t.user_id WHERE t.token_hash = ?`,
    )
    .get(sha256(m[1]));
  // Token expiry is always judged against real time, not the demo clock.
  if (!row || (row.expires_at && row.expires_at <= now.toISOString())) return null;
  db.prepare('UPDATE tokens SET last_used_at = ? WHERE id = ?').run(now.toISOString(), row.token_id);
  return { id: row.id, email: row.email, role: row.role, tokenId: row.token_id, tokenKind: row.kind };
}

export const revokeToken = (db, tokenId, userId) =>
  db.prepare('DELETE FROM tokens WHERE id = ? AND user_id = ?').run(tokenId, userId).changes > 0;
