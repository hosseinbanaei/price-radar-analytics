import { loadConfig } from './config.mjs';
import { migrate, openDb } from './db.mjs';
import { createContext } from './context.mjs';
import { startServer } from './server.mjs';
import { resetDemoIfStale } from './demo/reset.mjs';

const cfg = loadConfig();
const db = openDb(cfg.dbPath);
const applied = migrate(db);
const ctx = createContext({ cfg, db });
if (applied.length) ctx.log.info('migrations applied', { applied });
if (!db.prepare('SELECT 1 FROM users LIMIT 1').get()) ctx.log.warn('database is empty; run `npm run seed` to create the admin user and demo data');

const reset = () => resetDemoIfStale(ctx).catch((err) => ctx.log.error('demo reset failed', { error: err.message }));
if (cfg.demoMode) {
  // Before listening, so no visitor sees an empty market.
  if (!(await reset()) && cfg.scheduler) ctx.collector.start(cfg.schedulerTickSeconds);
  setInterval(reset, 10 * 60_000).unref();
}

const { server } = await startServer(ctx);
ctx.log.info('listening', { url: `http://${cfg.host}:${cfg.port}`, env: cfg.env });
if (cfg.scheduler && !cfg.demoMode) ctx.collector.start(cfg.schedulerTickSeconds);

function shutdown(signal) {
  ctx.log.info('shutting down', { signal });
  ctx.collector.stop();
  server.close(() => {
    db.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
