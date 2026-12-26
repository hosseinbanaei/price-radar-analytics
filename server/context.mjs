// Wires services together. Used by the server, the CLI and the tests.
import { createLogger } from './log.mjs';
import { createClock } from './clock.mjs';
import { createAlerts, createWebhookNotifier } from './alerts.mjs';
import { createFetcher } from './collector/fetcher.mjs';
import { createPipeline } from './collector/pipeline.mjs';
import { createCollector } from './collector/engine.mjs';
import { createMarket } from './market.mjs';
import { createDemoRuntime } from './demo/runtime.mjs';

/** inProcess: collectors read the demo storefronts directly, with no sockets or delays (seed, tests). */
export function createContext({ cfg, db, inProcess = false, log = createLogger(cfg.logLevel) }) {
  const clock = createClock(db);
  const demo = createDemoRuntime({ db, clock, failureRate: inProcess ? 0 : cfg.demoFailureRate });
  const notifiers = cfg.webhookUrl ? [createWebhookNotifier({ url: cfg.webhookUrl, secret: cfg.webhookSecret, log })] : [];
  const alerts = createAlerts({ db, clock, log, notifiers });
  const market = createMarket({ db, clock });
  const fetcher = createFetcher({
    fetchImpl: inProcess ? demo.fetch : fetch,
    userAgent: `PriceRadarBot/1.0 (+${cfg.botContact})`,
    ...(inProcess ? { sleep: async () => {} } : {}),
  });
  const pipeline = createPipeline({ db, alerts });
  const collector = createCollector({
    db, clock, log, fetcher, pipeline,
    backoffBaseMs: inProcess ? 0 : 5000,
    ...(inProcess ? { sleep: async () => {} } : {}),
    onJobSucceeded: () => {
      try {
        alerts.onMarketMoves(market.categoryMoves(7));
      } catch (err) {
        log.warn('market alert evaluation failed', { error: err.message });
      }
    },
  });
  return { cfg, db, log, clock, demo, alerts, market, fetcher, pipeline, collector };
}
