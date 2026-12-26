import { getSetting, setSetting, tx } from '../db.mjs';
import { verifyPassword } from '../auth.mjs';
import { createContext } from '../context.mjs';
import { seedDatabase } from '../seed.mjs';

let resetting = false;

function isStale(db, cfg) {
  const seededAt = Number(getSetting(db, 'demo_seeded_at', 0));
  const admin = db.prepare('SELECT password_hash FROM users WHERE email = ?').get(cfg.adminEmail.toLowerCase());
  return Date.now() - seededAt >= cfg.demoResetHours * 3_600_000 || !admin || !verifyPassword(cfg.adminPassword, admin.password_hash);
}

/** Re-seeds the whole database when the demo data is older than the reset interval. */
export async function resetDemoIfStale(ctx, seedOptions) {
  const { db, cfg, collector, log } = ctx;
  if (resetting || !isStale(db, cfg)) return false;
  resetting = true;
  try {
    collector.stop();
    await collector.drain();
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name != 'schema_migrations'").all();
    db.exec('PRAGMA foreign_keys=OFF');
    try {
      tx(db, () => tables.forEach((t) => db.exec(`DELETE FROM ${t.name}`)));
    } finally {
      db.exec('PRAGMA foreign_keys=ON');
    }
    await seedDatabase(createContext({ cfg, db, log, inProcess: true }), seedOptions);
    // Written last, so an interrupted seed is repeated at the next check.
    setSetting(db, 'demo_seeded_at', Date.now());
    return true;
  } finally {
    resetting = false;
    if (cfg.scheduler) collector.start(cfg.schedulerTickSeconds);
  }
}
