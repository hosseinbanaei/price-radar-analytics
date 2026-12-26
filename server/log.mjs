const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, silent: 99 };

/** Structured JSON logger; one line per event on stdout/stderr. */
export function createLogger(level = 'info', sink = null) {
  const min = LEVELS[level] ?? 20;
  const emit = (lvl, msg, fields) => {
    if (LEVELS[lvl] < min) return;
    const line = JSON.stringify({ t: new Date().toISOString(), level: lvl, msg, ...fields });
    if (sink) sink(line);
    else (lvl === 'error' || lvl === 'warn' ? process.stderr : process.stdout).write(line + '\n');
  };
  return {
    debug: (m, f) => emit('debug', m, f),
    info: (m, f) => emit('info', m, f),
    warn: (m, f) => emit('warn', m, f),
    error: (m, f) => emit('error', m, f),
  };
}
