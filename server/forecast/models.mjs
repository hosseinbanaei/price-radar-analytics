// Point forecasters. Each takes the training series y (oldest first) and a horizon h
// and returns h future values. They are deliberately simple: price series are short,
// step-like and promotion driven, so heavier models rarely earn their keep.

const last = (a) => a[a.length - 1];
const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
export const median = (a) => {
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** The price stays where it is. The baseline every other model must beat. */
export const naive = (y, h) => Array(h).fill(last(y));

/** Robust level: median of the last week, so a promotion dip does not become the forecast. */
export const median7 = (y, h) => Array(h).fill(median(y.slice(-7)));

/** Last value plus the recent average slope, damped so trends fade rather than run away. */
export function drift(y, h, phi = 0.96) {
  const k = Math.min(28, y.length - 1);
  const slope = k > 0 ? (last(y) - y[y.length - 1 - k]) / k : 0;
  let acc = 0;
  let damp = 1;
  return Array.from({ length: h }, () => {
    damp *= phi;
    acc += damp * slope;
    return last(y) + acc;
  });
}

function holtFilter(y, alpha, beta, phi) {
  let level = y[0];
  let trend = y.length > 1 ? (y[Math.min(6, y.length - 1)] - y[0]) / Math.min(6, y.length - 1) : 0;
  let sse = 0;
  for (let t = 1; t < y.length; t++) {
    const pred = level + phi * trend;
    sse += (y[t] - pred) ** 2;
    const prev = level;
    level = alpha * y[t] + (1 - alpha) * (level + phi * trend);
    trend = beta * (level - prev) + (1 - beta) * phi * trend;
  }
  return { level, trend, sse };
}

/** Damped-trend exponential smoothing; parameters picked by one-step squared error. */
export function holt(y, h) {
  if (y.length < 8) return naive(y, h);
  let best = null;
  for (const alpha of [0.2, 0.4, 0.6, 0.8]) {
    for (const beta of [0.05, 0.1, 0.2]) {
      for (const phi of [0.8, 0.9, 0.98]) {
        const f = holtFilter(y, alpha, beta, phi);
        if (!best || f.sse < best.sse) best = { ...f, phi };
      }
    }
  }
  let damp = 1;
  let acc = 0;
  return Array.from({ length: h }, () => {
    damp *= best.phi;
    acc += damp * best.trend;
    return best.level + acc;
  });
}

export const MODELS = { naive, median7, drift, holt };
export { mean };
