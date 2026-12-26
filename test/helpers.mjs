import { openDb, migrate } from '../server/db.mjs';
import { loadConfig } from '../server/config.mjs';
import { createContext } from '../server/context.mjs';
import { createLogger } from '../server/log.mjs';
import { seedDatabase } from '../server/seed.mjs';
import { startServer } from '../server/server.mjs';

export function makeContext(env = {}) {
  const cfg = loadConfig({ PORT: '0', ADMIN_PASSWORD: 'test-password-123', LOGIN_RATE_LIMIT_PER_MIN: '5', ...env });
  const db = openDb(':memory:');
  migrate(db);
  return createContext({ cfg, db, inProcess: true, log: createLogger('silent') });
}

/** A fully seeded context. Seeding takes about a second, so each test file builds it once. */
export async function seededContext(env) {
  const ctx = makeContext(env);
  await seedDatabase(ctx);
  return ctx;
}

export async function withServer(ctx, fn) {
  const { server } = await startServer(ctx);
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (path, { method = 'GET', body, token } = {}) => {
    const res = await fetch(base + path, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json().catch(() => null), headers: res.headers };
  };
  try {
    return await fn({ base, call });
  } finally {
    await new Promise((r) => server.close(r));
  }
}

export const login = async (call, ctx) => (await call('/api/auth/login', { method: 'POST', body: { email: ctx.cfg.adminEmail, password: 'test-password-123' } })).body.token;
