CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin', 'user')),
  created_at TEXT NOT NULL
);

CREATE TABLE tokens (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('session', 'api')),
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  expires_at TEXT,
  last_used_at TEXT
);

CREATE TABLE stores (
  id INTEGER PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  base_url TEXT NOT NULL,
  adapter TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'USD',
  enabled INTEGER NOT NULL DEFAULT 1,
  crawl_delay_ms INTEGER NOT NULL DEFAULT 150,
  refresh_minutes INTEGER NOT NULL DEFAULT 60
);

CREATE TABLE products (
  id INTEGER PRIMARY KEY,
  gtin TEXT UNIQUE,
  brand TEXT NOT NULL,
  model TEXT,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  image_url TEXT,
  attributes TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE INDEX idx_products_brand ON products(brand);
CREATE INDEX idx_products_category ON products(category);

-- A listing of a product in one store. Only 'confirmed' mappings feed prices,
-- comparisons and forecasts; 'review' mappings wait for a human decision.
CREATE TABLE product_sources (
  id INTEGER PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  sku TEXT NOT NULL,
  url TEXT NOT NULL,
  title TEXT NOT NULL,
  match_status TEXT NOT NULL CHECK (match_status IN ('confirmed', 'review')),
  match_method TEXT NOT NULL CHECK (match_method IN ('gtin', 'model', 'fuzzy', 'manual', 'new', 'capture')),
  match_confidence REAL NOT NULL,
  match_note TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  last_price_cents INTEGER,
  last_available INTEGER,
  last_observed_at TEXT,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  UNIQUE (store_id, sku)
);
CREATE INDEX idx_sources_product ON product_sources(product_id);

-- Append-only observation log. Prices are never overwritten.
CREATE TABLE price_snapshots (
  id INTEGER PRIMARY KEY,
  source_id INTEGER NOT NULL REFERENCES product_sources(id) ON DELETE CASCADE,
  observed_at TEXT NOT NULL,
  price_cents INTEGER NOT NULL CHECK (price_cents > 0),
  list_price_cents INTEGER,
  currency TEXT NOT NULL,
  available INTEGER NOT NULL,
  job_id INTEGER,
  UNIQUE (source_id, observed_at)
);
CREATE INDEX idx_snapshots_source_time ON price_snapshots(source_id, observed_at);
CREATE TRIGGER price_snapshots_immutable BEFORE UPDATE ON price_snapshots
BEGIN SELECT RAISE(ABORT, 'price_snapshots is append-only'); END;

CREATE TABLE watchlists (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (user_id, name)
);
CREATE TABLE watchlist_items (
  watchlist_id INTEGER NOT NULL REFERENCES watchlists(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  added_at TEXT NOT NULL,
  PRIMARY KEY (watchlist_id, product_id)
);

CREATE TABLE alert_rules (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  product_id INTEGER REFERENCES products(id) ON DELETE CASCADE,
  category TEXT,
  type TEXT NOT NULL CHECK (type IN ('price_drop', 'price_increase', 'target_price', 'back_in_stock', 'market_move')),
  threshold REAL,
  cooldown_hours REAL NOT NULL DEFAULT 12,
  enabled INTEGER NOT NULL DEFAULT 1,
  last_fired_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_rules_product ON alert_rules(product_id);

CREATE TABLE notifications (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  rule_id INTEGER REFERENCES alert_rules(id) ON DELETE SET NULL,
  product_id INTEGER REFERENCES products(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  payload TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  read_at TEXT
);
CREATE INDEX idx_notifications_user ON notifications(user_id, created_at);

CREATE TABLE collection_jobs (
  id INTEGER PRIMARY KEY,
  store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('discover', 'refresh')),
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'dead')),
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  run_after TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT,
  items_seen INTEGER NOT NULL DEFAULT 0,
  items_changed INTEGER NOT NULL DEFAULT 0,
  items_rejected INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  trigger TEXT NOT NULL DEFAULT 'schedule',
  created_at TEXT NOT NULL
);
CREATE INDEX idx_jobs_status ON collection_jobs(status, run_after);

CREATE TABLE forecasts (
  id INTEGER PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  as_of TEXT NOT NULL,
  generated_at TEXT NOT NULL,
  model TEXT NOT NULL,
  reliability TEXT NOT NULL,
  horizon_days INTEGER NOT NULL,
  result TEXT NOT NULL,
  UNIQUE (product_id, as_of)
);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
