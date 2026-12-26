const int = (v, d) => (Number.isFinite(Number(v)) && v !== '' && v != null ? Number(v) : d);

export function loadConfig(env = process.env) {
  const port = int(env.PORT, 8787);
  const publicUrl = (env.PUBLIC_URL || `http://127.0.0.1:${port}`).replace(/\/$/, '');
  // A public demo: the sign-in screen shows the account, data is re-seeded periodically and no webhook is sent.
  const demoMode = env.DEMO_MODE === '1';
  const cfg = {
    demoMode,
    demoResetHours: int(env.DEMO_RESET_HOURS, 6),
    env: env.NODE_ENV || 'development',
    host: env.HOST || '127.0.0.1',
    port,
    publicUrl,
    dbPath: env.DB_PATH || 'data/priceradar.db',
    adminEmail: env.ADMIN_EMAIL || 'admin@priceradar.test',
    adminPassword: env.ADMIN_PASSWORD || '',
    sessionTtlHours: int(env.SESSION_TTL_HOURS, 168),
    rateLimitPerMin: int(env.RATE_LIMIT_PER_MIN, 240),
    loginRateLimitPerMin: int(env.LOGIN_RATE_LIMIT_PER_MIN, 10),
    trustProxy: env.TRUST_PROXY === '1',
    allowedOrigins: (env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean),
    scheduler: (env.SCHEDULER || 'on') === 'on',
    schedulerTickSeconds: int(env.SCHEDULER_TICK_SECONDS, 15),
    demoStoresBaseUrl: (env.DEMO_STORES_BASE_URL || `http://127.0.0.1:${port}/demo`).replace(/\/$/, ''),
    demoFailureRate: Math.min(1, Math.max(0, int(env.DEMO_FAILURE_RATE, 0.05))),
    botContact: env.BOT_CONTACT || 'https://example.invalid/priceradar-bot',
    webhookUrl: demoMode ? '' : env.WEBHOOK_URL || '',
    webhookSecret: env.WEBHOOK_SECRET || '',
    logLevel: env.LOG_LEVEL || 'info',
  };
  if (cfg.env === 'production' && cfg.adminPassword.length < 12) {
    throw new Error('ADMIN_PASSWORD must be at least 12 characters in production');
  }
  return cfg;
}
