import { loadConfig } from './config.mjs';
import { migrate, openDb } from './db.mjs';
import { createContext } from './context.mjs';
import { seedDatabase } from './seed.mjs';

const [cmd] = process.argv.slice(2);
const cfg = loadConfig();
const db = openDb(cfg.dbPath);

if (cmd === 'migrate') {
  const applied = migrate(db);
  console.log(applied.length ? `applied: ${applied.join(', ')}` : 'database is up to date');
} else if (cmd === 'seed') {
  migrate(db);
  const ctx = createContext({ cfg, db, inProcess: true });
  const out = await seedDatabase(ctx);
  console.log(`seeded ${out.products} products, ${out.sources} listings, ${out.snapshots} price snapshots`);
  console.log(`admin login: ${out.adminEmail}${out.generatedPassword ? `  password: ${out.generatedPassword}  (generated; set ADMIN_PASSWORD to choose your own)` : ''}`);
} else {
  console.error('usage: cli.mjs migrate | seed');
  process.exitCode = 2;
}
db.close();
