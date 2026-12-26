# PriceRadar architecture

Canonical description of the current state. Verified with `npm test` and a browser run of the UI.

## Shape

One Node 26 process serves the API (`/api`), the dashboard (`web/`), and the demo storefronts (`/demo`). SQLite (`node:sqlite`, WAL) is the only datastore. An in-process scheduler runs the collection queue. No runtime dependencies, no build step.

```
storefronts (/demo) <--HTTP, robots-aware--  collector (queue, retries)
                                                  |  raw record
                                    validate -> match -> append snapshot -> alerts
                                                  |
                      SQLite  <--  market read model (cached daily series)  -->  API  -->  web / extension
                                                  |
                                           forecast pipeline
```

## Data model (`server/migrations/001_init.sql`)

- `stores`, `products`, `product_sources` (listing of a product in a store; `match_status` confirmed|review, method, confidence, note; denormalised last price/stock for fast reads).
- `price_snapshots`: append-only (an UPDATE trigger aborts); unique per (source, instant). Unchanged prices are still recorded, so availability and "seen on" history are complete.
- `watchlists`/`watchlist_items`, `alert_rules`, `notifications`.
- `collection_jobs` (durable queue: status, attempts, run_after, counters, error), `forecasts` (cached results per product and day), `settings` (demo clock offset, simulation origin), `users`/`tokens` (session and API tokens, stored as SHA-256 hashes; passwords use scrypt).

Prices are integer cents. Timestamps are UTC ISO strings.

## Collection

- Adapters (`collector/adapters`) turn one store's pages into a common raw record: `lumen` (JSON-LD), `gridline` (microdata and data attributes), `voltpost` (JSON API). Adding a store means one adapter plus a `stores` row.
- Fetcher: robots.txt (cached 1 h), crawl delay, per-host throttle, timeout, 2 MB cap, status mapping (429/5xx retryable, 401/403 and robots denials terminal, 404 marks the listing inactive).
- Engine: jobs `discover` (walk listings) and `refresh` (re-fetch known listings). Per-item retries, then job-level retry with exponential backoff up to 3 attempts, then `dead`. A run fails retryably when over half the items fail. Crashed `running` jobs are re-queued at start-up. Cross-origin links from a listing are rejected.
- Pipeline validation: SKU, title, brand, positive price in range, currency equal to the store's, known availability, and a plausibility check against the last price (ratio outside 0.2-5 is rejected and counted).

## Matching (`server/matching.mjs`)

Auto-merge only on (1) a check-digit-valid GTIN, or (2) an exact brand+model with no conflicting variant words (Pro/Max/Plus...), accessory words, specs (capacity, size, refresh rate; subset-compatible) or colour, and where both sides state specs and colour. Title similarity (Jaccard on identity tokens >= 0.8) only creates a `review` mapping. A second SKU from the same store for the same product also goes to review. Review mappings are excluded from prices, comparisons, indices and forecasts; admins confirm (merge) or reject (split into its own product) in the Matching page. Observations of review listings are still recorded.

## Forecasting (`server/forecast`)

Series: best in-stock price per day across confirmed listings. Steps: daily resampling, gap carry-forward (counted), removal of isolated one-day spikes; 28-day log-linear trend with t-statistic (flagged as indicative); candidate models `naive`, `median7`, `drift` (damped), `holt` (damped trend, grid-searched); rolling-origin backtest (horizon 14, weekly origins, up to 12) reporting MAE, MAPE, MASE and delta against the naive baseline.

A model is used only if it cuts baseline MAE by 3%; otherwise the forecast is the latest price and says so. The 10-90% band is the empirical error quantile per horizon from the backtest, widened monotonically, and its out-of-sample coverage is computed (bands built only from earlier origins). Reliability: `insufficient` (< 21 days: flat placeholder, no band), `low` (< 4 backtest windows or poorly calibrated), `moderate` (calibrated). There is deliberately no "high". The UI draws predictions dashed and shaded, separated from observed prices by a divider.

## Alerts

Evaluated in the pipeline when a confirmed listing's observation changes the product's best in-stock price or stock: `price_drop`, `price_increase` (percent), `target_price` (dollars, crossing), `back_in_stock`; `market_move` runs after each successful job on category price indices. Rules are per user, per product, per category, or for any product on the user's watchlists, with a cooldown. Delivery: in-app notifications, plus an optional signed webhook notifier (operator-configured URL only, so users cannot trigger server-side requests to arbitrary hosts).

## Demo storefronts and clock

`server/demo/simulate.mjs` is a deterministic function of (store, product, day index): random-walk level with drift, per-store promotions, a market-wide sale, stock-outs, store-specific price endings. Seeding discovers listings through the real pipeline, then backfills daily observations from the same simulation (150 days). The demo clock (`settings.clock_offset_ms`) lets an admin advance one day and collect.

## API, auth, security

Bearer tokens (session 7 days; API tokens for the extension, revocable). Roles `admin`/`user`; collection control and match decisions are admin-only. Fixed-window rate limits (per IP; stricter on login). Schema validation on bodies, parameterised SQL only, body size cap, strict CSP (`script-src 'self'`), `nosniff`, frame denial, CORS allow-list plus extension origins. All dynamic text in the UI is escaped (`html` template tag). OpenAPI is generated from the route table.

## Extension (`extension/`)

MV3. Permissions: `activeTab`, `scripting`, `storage`; host access is optional and requested for the configured server origin only. Page reading happens on click via `scripting.executeScript`. Extraction (`lib/extract.js`) is pure and tested; the server accepts the capture at `/api/extension/track`, which files it under a per-site store (`adapter=extension`, never crawled) and runs the normal matching.

## Known limits

- Single instance: in-memory rate limiter and in-process scheduler. SQLite writes are serialised.
- Session token lives in `localStorage` (acceptable for this prototype; use httpOnly cookies plus CSRF protection for a public multi-tenant service).
- Seeded history comes from the simulator, so forecast quality figures describe the simulator, not real markets.
- Backtests use at most 12 weekly origins; short histories yield `low` reliability by design.
- No seasonal model; weekly patterns are not modelled.
- The demo storefronts are served by the production process; hide `/demo` at the proxy for a real deployment.
- The extension is tested at the extraction and API-client level; no automated browser-level extension test exists.
- Price snapshots, collection jobs and expired sessions are never pruned, so the database grows for as long as the scheduler runs.

## Live demo

The live server runs with `DEMO_MODE=1`: the admin account is shown on the sign-in screen, `server/demo/reset.mjs` re-seeds the database every `DEMO_RESET_HOURS`, the demo clock is capped at 30 days and no webhook is sent.

