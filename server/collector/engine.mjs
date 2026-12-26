// Collection engine: a durable job queue (SQLite) with retries, plus the scheduler.
import { CollectError } from './fetcher.mjs';
import { RejectedError } from './pipeline.mjs';
import { ADAPTERS } from './adapters/index.mjs';

const MAX_PAGES = 30;
const ITEM_RETRIES = 2;

export function createCollector({ db, clock, log, fetcher, pipeline, onJobSucceeded, backoffBaseMs = 5000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const nowIso = () => new Date().toISOString(); // queue mechanics use real time
  let draining = null;
  let timer = null;

  const storeById = db.prepare('SELECT * FROM stores WHERE id = ?');

  function enqueue(storeId, kind, trigger = 'schedule') {
    const t = nowIso();
    const info = db
      .prepare("INSERT INTO collection_jobs (store_id, kind, status, run_after, trigger, created_at) VALUES (?, ?, 'queued', ?, ?, ?)")
      .run(storeId, kind, t, trigger, t);
    return Number(info.lastInsertRowid);
  }

  /** Jobs left 'running' by a crash go back to the queue. */
  function recoverStale() {
    return db.prepare("UPDATE collection_jobs SET status = 'queued', run_after = ? WHERE status = 'running'").run(nowIso()).changes;
  }

  function claim() {
    return db
      .prepare(
        `UPDATE collection_jobs SET status = 'running', started_at = ?, attempts = attempts + 1
         WHERE id = (SELECT id FROM collection_jobs WHERE status = 'queued' AND run_after <= ? ORDER BY run_after, id LIMIT 1)
         RETURNING *`,
      )
      .get(nowIso(), nowIso());
  }

  async function fetchItem(url, store) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await fetcher.get(url, { minDelayMs: store.crawl_delay_ms });
      } catch (err) {
        if (!(err instanceof CollectError) || !err.retryable || attempt >= ITEM_RETRIES) throw err;
        await sleep(err.retryAfterMs ? Math.min(err.retryAfterMs, 2000) : 250 * (attempt + 1));
      }
    }
  }

  const sameOrigin = (store, url) => new URL(url).origin === new URL(store.base_url).origin;

  async function listUrls(store, adapter) {
    const urls = [];
    let next = adapter.firstListingUrl(store);
    for (let page = 0; next && page < MAX_PAGES; page++) {
      const res = await fetchItem(next, store);
      const parsed = adapter.parseListing(res.text, next);
      urls.push(...parsed.urls);
      next = parsed.next && sameOrigin(store, parsed.next) ? parsed.next : null;
    }
    return urls;
  }

  async function execute(job) {
    const store = storeById.get(job.store_id);
    if (!store || !store.enabled) throw new CollectError('store disabled or missing', { code: 'disabled' });
    const adapter = ADAPTERS[store.adapter];
    if (!adapter) throw new CollectError(`no adapter ${store.adapter}`, { code: 'no_adapter' });

    let urls;
    if (job.kind === 'discover') urls = await listUrls(store, adapter);
    else {
      urls = db.prepare('SELECT url FROM product_sources WHERE store_id = ? AND active = 1').all(store.id).map((r) => r.url);
      if (!urls.length) urls = await listUrls(store, adapter);
    }

    const stats = { seen: 0, changed: 0, rejected: 0, errors: 0, gone: 0, lastError: null };
    for (const url of [...new Set(urls)]) {
      stats.seen += 1;
      try {
        if (!sameOrigin(store, url)) throw new RejectedError('listing points outside the store origin');
        const res = await fetchItem(url, store);
        const raw = adapter.parseProduct(res.text, url);
        const r = pipeline.ingest({ store, raw, url, jobId: job.id, observedAt: clock.now() });
        if (r.outcome === 'created' || r.outcome === 'changed') stats.changed += 1;
      } catch (err) {
        if (err instanceof RejectedError) {
          stats.rejected += 1;
          log.warn('item rejected', { store: store.slug, url, reason: err.message });
        } else if (err instanceof CollectError && err.code === 'not_found') {
          stats.gone += 1;
          db.prepare('UPDATE product_sources SET active = 0 WHERE store_id = ? AND url = ?').run(store.id, url);
        } else if (err instanceof CollectError && !err.retryable) {
          throw err; // robots or access denial: stop the whole run, do not retry
        } else {
          stats.errors += 1;
          stats.lastError = err.message;
          log.warn('item failed', { store: store.slug, url, error: err.message });
        }
      }
    }
    if (stats.seen && stats.errors / stats.seen > 0.5) {
      throw new CollectError(`too many failed items (${stats.errors}/${stats.seen}): ${stats.lastError}`, { code: 'bulk_failure', retryable: true });
    }
    return stats;
  }

  async function runJob(job) {
    const t0 = Date.now();
    try {
      const stats = await execute(job);
      const note = [stats.errors && `${stats.errors} items failed`, stats.gone && `${stats.gone} listings gone`].filter(Boolean).join('; ') || null;
      db.prepare("UPDATE collection_jobs SET status = 'succeeded', finished_at = ?, items_seen = ?, items_changed = ?, items_rejected = ?, error = ? WHERE id = ?")
        .run(nowIso(), stats.seen, stats.changed, stats.rejected, note, job.id);
      log.info('job succeeded', { job: job.id, store: job.store_id, kind: job.kind, ms: Date.now() - t0, ...stats });
      onJobSucceeded?.(job, stats);
    } catch (err) {
      const retryable = err instanceof CollectError ? err.retryable : true;
      const exhausted = job.attempts >= job.max_attempts;
      if (retryable && !exhausted) {
        const wait = err.retryAfterMs ?? backoffBaseMs * 4 ** (job.attempts - 1);
        db.prepare("UPDATE collection_jobs SET status = 'queued', run_after = ?, error = ? WHERE id = ?")
          .run(new Date(Date.now() + wait).toISOString(), err.message, job.id);
        log.warn('job will retry', { job: job.id, attempt: job.attempts, waitMs: wait, error: err.message });
      } else {
        db.prepare('UPDATE collection_jobs SET status = ?, finished_at = ?, error = ? WHERE id = ?')
          .run(retryable ? 'dead' : 'failed', nowIso(), err.message, job.id);
        log.error('job failed', { job: job.id, store: job.store_id, dead: retryable, error: err.message });
      }
    }
  }

  /** Enqueues refresh jobs for stores whose last run is older than their interval. */
  function ensureScheduled() {
    for (const s of db.prepare('SELECT * FROM stores WHERE enabled = 1').all()) {
      const open = db.prepare("SELECT 1 FROM collection_jobs WHERE store_id = ? AND status IN ('queued', 'running')").get(s.id);
      if (open) continue;
      const last = db.prepare('SELECT created_at FROM collection_jobs WHERE store_id = ? ORDER BY id DESC LIMIT 1').get(s.id);
      if (!last || Date.parse(last.created_at) + s.refresh_minutes * 60_000 <= Date.now()) enqueue(s.id, 'refresh');
    }
  }

  /** Runs every due job one after another; resolves when nothing is due. */
  function drain() {
    draining ??= (async () => {
      for (let job = claim(); job; job = claim()) await runJob(job);
    })().finally(() => (draining = null));
    return draining;
  }

  return {
    enqueue,
    recoverStale,
    drain,
    ensureScheduled,
    start(tickSeconds, { schedule = true } = {}) {
      clearInterval(timer);
      recoverStale();
      const tick = () => {
        if (schedule) ensureScheduled();
        drain().catch((err) => log.error('drain failed', { error: err.message }));
      };
      timer = setInterval(tick, tickSeconds * 1000);
      timer.unref();
      tick();
    },
    stop: () => clearInterval(timer),
  };
}
