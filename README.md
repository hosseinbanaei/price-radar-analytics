# PriceRadar

[![CI](https://github.com/hosseinbanaei/price-radar-analytics/actions/workflows/ci.yml/badge.svg)](https://github.com/hosseinbanaei/price-radar-analytics/actions/workflows/ci.yml)

Price monitoring and market analytics. It collects prices from stores, keeps every observation, matches listings to products conservatively, forecasts short-term prices with honest uncertainty, raises alerts, and ships a browser extension to add products from any page.

The bundled demonstration runs entirely on three fictional storefronts served by the app itself. No third-party site is contacted and nothing costs money.

- Backend: Node 22.13 or newer (developed on 26), zero runtime dependencies (`node:http`, `node:sqlite`).
- Frontend: vanilla ES modules and hand-written SVG charts, no build step.
- Extension: Manifest V3, plain JavaScript.

## Live demo

https://price-radar.banaei.dev, shared public account:

| Email | Password |
|---|---|
| `admin@priceradar.test` | `priceradar-demo` |

The sign-in screen shows the same account. The data is re-seeded every 6 hours.

## Screenshots

![Market overview](docs/screenshots/market.webp)

![Product catalog](docs/screenshots/catalog.webp)

![Product price history and forecast](docs/screenshots/product.webp)

## Quick start

```sh
cp .env.example .env          # then edit ADMIN_PASSWORD
npm run seed                  # migrates, creates the admin user, discovers stores, backfills ~150 days
npm start                     # http://127.0.0.1:8787
npm test                      # Node test runner, a few seconds
```

Sign in with `ADMIN_EMAIL` / `ADMIN_PASSWORD`. If `ADMIN_PASSWORD` is empty, `seed` generates one and prints it once.

With `DEMO_MODE=1` the server is a public demo: the sign-in screen shows that account, all data is re-seeded every `DEMO_RESET_HOURS` (6), the demo clock advances at most 30 days and no webhook is sent.

In the app, open **Collection** and press *Advance demo clock by 1 day and collect*: the storefronts publish the next simulated day, collectors run, alerts evaluate and forecasts refresh.

## What is where

| Path | Purpose |
|---|---|
| `server/` | API, collection engine, matching, forecasting, alerts, migrations |
| `server/demo/` | Fictional catalogue, deterministic price simulation, three storefronts |
| `web/` | Dashboard (served by the same process) |
| `extension/` | Browser extension source |
| `test/` | Node test runner suites and saved HTML/JSON fixtures |
| `scripts/`, `.github/workflows/ci.yml` | Publishing the live demo |
| `deploy/`, `Dockerfile`, `docker-compose.yml` | Self-hosting |
| `docs/ARCHITECTURE.md` | Design, data model, decisions, known limits |

API reference: `/api/docs` (HTML) and `/api/openapi.json`.

## Configuration

All settings are environment variables; see `.env.example`. Important ones:

- `NODE_ENV=production` makes the server refuse to start without a 12+ character `ADMIN_PASSWORD`.
- `PUBLIC_URL`, `ALLOWED_ORIGINS`: origin used in links and CORS. Browser extensions are always allowed to call the API (they authenticate with bearer tokens, never cookies).
- `TRUST_PROXY=1` only behind a reverse proxy that sets `X-Forwarded-For`; it affects rate limiting.
- `SCHEDULER=on` runs refresh jobs per store every `refresh_minutes` (default 60).
- `DEMO_FAILURE_RATE` makes the demo stores answer 503 now and then so retries are visible.
- `WEBHOOK_URL` / `WEBHOOK_SECRET`: optional adapter that POSTs every notification, signed with HMAC-SHA256 in `x-priceradar-signature`.

## Self-hosting on its own subdomain

1. DNS: point `radar.example.com` at the host.
2. Copy the project, create `.env` (`NODE_ENV=production`, a strong `ADMIN_PASSWORD`, `PUBLIC_URL=https://radar.example.com`, `TRUST_PROXY=1`).
3. Docker: `docker compose build && docker compose run --rm priceradar node server/cli.mjs seed && docker compose up -d`. Without Docker, use `deploy/priceradar.service`.
4. Put `deploy/nginx.conf` (or any TLS proxy) in front. The app listens on `127.0.0.1:8787` only.
5. Data lives in one SQLite file (`/data/priceradar.db` in Docker). Back it up with `sqlite3 priceradar.db ".backup copy.db"`.

Migrations run automatically at start-up; `npm run migrate` runs them on demand. The demo storefronts are part of the server and stay reachable at `/demo/`; to hide them in production set `SCHEDULER=off` and disable the stores, or run behind a path filter (see the architecture notes).

## Browser extension

1. Chrome/Edge: `chrome://extensions`, enable Developer mode, *Load unpacked*, choose `extension/`.
2. In PriceRadar open **Settings**, create an API token and copy it (shown once).
3. Open the extension options, enter the server URL and token, press *Save and grant access*. The browser asks for permission for that one origin; the server must be https unless it is localhost.
4. On any product page click the toolbar icon. It reads JSON-LD, microdata or Open Graph tags on demand (only after you click), shows what it found, tells you whether the product is already tracked, and lets you add it or open its analytics page.

Try it on the demo stores: `http://127.0.0.1:8787/demo/` (the extension accepts plain http for localhost).

Packaging for a store: zip the contents of `extension/`; no build step is needed.

## Responsible collection

Collectors identify themselves (`PriceRadarBot/1.0`), obey `robots.txt` (including `Crawl-delay`), throttle per host, stop on 401/403 instead of working around them, and only follow links on the store's own origin. They never solve CAPTCHAs or log in. Add a real store only after checking its terms and writing an adapter for it.
