// Forecasting pipeline: preprocess -> detect trend -> rolling-origin backtest ->
// pick a model only if it beats the naive baseline -> calibrate an empirical interval.
import { MODELS, median, mean } from './models.mjs';
import { addDays, dayStart, DAY_MS } from '../clock.mjs';

const HORIZON = 14;
const MIN_HISTORY = 21; // below this nothing is evaluated and no band is drawn
const MIN_TRAIN = 28;
const MIN_ORIGINS_FOR_BAND = 4;
const MODEL_MARGIN = 0.97; // a model must cut baseline MAE by at least 3%

const quantile = (sorted, q) => {
  if (!sorted.length) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
};

/**
 * Makes the series daily and gap free. Gaps are carried forward and counted;
 * isolated one-day spikes (likely scrape errors) are replaced by the local median.
 */
export function preprocess(points) {
  if (!points.length) return { dates: [], values: [], imputed: 0, cleaned: 0 };
  const byDate = new Map(points.map((p) => [p.date, p.value]));
  const first = points[0].date;
  const days = Math.round((dayStart(points.at(-1).date) - dayStart(first)) / DAY_MS);
  const dates = [];
  const values = [];
  let imputed = 0;
  for (let i = 0; i <= days; i++) {
    const d = addDays(first, i);
    dates.push(d);
    if (byDate.has(d)) values.push(byDate.get(d));
    else {
      values.push(values.at(-1));
      imputed += 1;
    }
  }
  let cleaned = 0;
  for (let i = 3; i < values.length - 3; i++) {
    const m = median([...values.slice(i - 3, i), ...values.slice(i + 1, i + 4)]);
    const neighbours = [values[i - 1], values[i + 1]];
    const isolated = neighbours.every((n) => Math.abs(n - m) / m < 0.05);
    if (isolated && Math.abs(values[i] - m) / m > 0.4) {
      values[i] = m;
      cleaned += 1;
    }
  }
  return { dates, values, imputed, cleaned };
}

/** Log-linear trend over the last 28 days with a t statistic. Indicative only: prices are autocorrelated. */
export function detectTrend(values) {
  const y = values.slice(-28).map(Math.log);
  const n = y.length;
  if (n < 14) return { direction: 'unknown', pctPerWeek: null, confident: false };
  const xs = y.map((_, i) => i);
  const mx = mean(xs);
  const my = mean(y);
  const sxx = xs.reduce((s, x) => s + (x - mx) ** 2, 0);
  const slope = xs.reduce((s, x, i) => s + (x - mx) * (y[i] - my), 0) / sxx;
  const resid = y.map((v, i) => v - (my + slope * (xs[i] - mx)));
  const se = Math.sqrt(resid.reduce((s, r) => s + r * r, 0) / (n - 2) / sxx);
  const t = se > 0 ? slope / se : slope === 0 ? 0 : Infinity * Math.sign(slope);
  const pctPerWeek = (Math.exp(slope * 7) - 1) * 100;
  const confident = Math.abs(t) > 2 && Math.abs(pctPerWeek) >= 0.5;
  return { direction: !confident ? 'flat' : slope < 0 ? 'falling' : 'rising', pctPerWeek: Math.round(pctPerWeek * 100) / 100, confident };
}

/** Rolling-origin evaluation. errors[model][h] holds signed errors (actual - forecast) per origin. */
export function backtest(y, { horizon = HORIZON, minTrain = MIN_TRAIN, step = 7, maxOrigins = 12, models = MODELS } = {}) {
  const origins = [];
  for (let o = y.length - horizon; o >= minTrain && origins.length < maxOrigins; o -= step) origins.unshift(o);
  const out = {};
  for (const name of Object.keys(models)) out[name] = { errors: [], absSum: 0, pctSum: 0, count: 0, scaled: 0 };
  for (const o of origins) {
    const train = y.slice(0, o);
    const actual = y.slice(o, o + horizon);
    let scale = 0;
    for (let i = 1; i < train.length; i++) scale += Math.abs(train[i] - train[i - 1]);
    scale /= train.length - 1;
    for (const [name, fn] of Object.entries(models)) {
      const f = fn(train, horizon);
      const errs = actual.map((a, i) => a - f[i]);
      const m = out[name];
      m.errors.push(errs);
      for (let i = 0; i < horizon; i++) {
        m.absSum += Math.abs(errs[i]);
        m.pctSum += Math.abs(errs[i]) / actual[i];
        m.count += 1;
      }
      m.scaled += scale > 0 ? errs.reduce((s, e) => s + Math.abs(e), 0) / horizon / scale : 0;
    }
  }
  const summary = {};
  for (const [name, m] of Object.entries(out)) {
    summary[name] = m.count
      ? { mae: m.absSum / m.count, mape: (m.pctSum / m.count) * 100, mase: m.scaled / origins.length, errors: m.errors }
      : { mae: null, mape: null, mase: null, errors: [] };
  }
  return { origins: origins.length, models: summary };
}

/** Empirical q10/q90 error bands per horizon, widening monotonically with the horizon. */
function bands(errorRows, horizon) {
  const out = [];
  let lo = 0;
  let hi = 0;
  const pooled = errorRows.flat().sort((a, b) => a - b);
  for (let h = 0; h < horizon; h++) {
    const col = errorRows.map((r) => r[h]).sort((a, b) => a - b);
    const src = col.length >= 6 ? col : pooled;
    lo = Math.min(lo, quantile(src, 0.1));
    hi = Math.max(hi, quantile(src, 0.9));
    out.push({ lo, hi });
  }
  return out;
}

/** Out-of-sample coverage: bands for each origin are built only from earlier origins. */
function coverage(errorRows, horizon) {
  let inside = 0;
  let total = 0;
  for (let i = 3; i < errorRows.length; i++) {
    const b = bands(errorRows.slice(0, i), horizon);
    errorRows[i].forEach((e, h) => {
      total += 1;
      if (e >= b[h].lo && e <= b[h].hi) inside += 1;
    });
  }
  return total ? inside / total : null;
}

const round2 = (v) => Math.round(v * 100) / 100;

/**
 * series: [{date:'YYYY-MM-DD', value:number}] observed daily prices (any currency unit).
 * Returns a forecast that states its own reliability and never claims more than it measured.
 */
export function forecast(series, { horizon = HORIZON } = {}) {
  const pre = preprocess(series);
  const y = pre.values;
  const n = y.length;
  const base = {
    horizon,
    history: { days: n, imputed: pre.imputed, cleaned: pre.cleaned, from: pre.dates[0] ?? null, to: pre.dates.at(-1) ?? null },
    trend: detectTrend(y),
  };
  if (n === 0) return { ...base, model: 'none', reliability: 'insufficient', note: 'No price history yet.', points: [], evaluation: null };

  const lastDate = pre.dates.at(-1);
  const naiveFc = MODELS.naive(y, horizon);
  const asPoints = (values, band) =>
    values.map((v, i) => ({ date: addDays(lastDate, i + 1), value: round2(v), lo: band ? round2(Math.max(v * 0.5, v + band[i].lo)) : null, hi: band ? round2(v + band[i].hi) : null }));

  if (n < MIN_HISTORY) {
    return { ...base, model: 'naive', reliability: 'insufficient', note: `Only ${n} days of history (at least ${MIN_HISTORY} needed). Showing the latest price held flat; this is a placeholder, not a prediction.`, points: asPoints(naiveFc, null), evaluation: null };
  }

  const bt = backtest(y, { horizon });
  const naiveMae = bt.models.naive.mae;
  let chosen = 'naive';
  if (bt.origins > 0 && naiveMae !== null) {
    const ranked = Object.entries(bt.models).filter(([k, v]) => k !== 'naive' && v.mae !== null).sort((a, b) => a[1].mae - b[1].mae);
    if (ranked[0] && ranked[0][1].mae <= naiveMae * MODEL_MARGIN) chosen = ranked[0][0];
  }
  const evaluation = {
    origins: bt.origins,
    chosen,
    models: Object.entries(bt.models).map(([name, m]) => ({
      name,
      mae: m.mae === null ? null : round2(m.mae),
      mape: m.mape === null ? null : round2(m.mape),
      mase: m.mase === null ? null : round2(m.mase),
      vsNaive: m.mae === null || !naiveMae ? null : round2((m.mae / naiveMae - 1) * 100),
    })),
    coverage80: null,
  };
  const values = MODELS[chosen](y, horizon);

  if (bt.origins < MIN_ORIGINS_FOR_BAND) {
    return { ...base, model: chosen, reliability: 'low', note: `Only ${bt.origins} backtest windows fit in ${n} days, too few to calibrate an uncertainty band. Treat as a rough guide.`, points: asPoints(values, null), evaluation };
  }
  const rows = bt.models[chosen].errors;
  const cov = coverage(rows, horizon);
  evaluation.coverage80 = cov === null ? null : round2(cov);
  const calibrated = cov !== null && cov >= 0.65 && cov <= 0.95;
  const note =
    (chosen === 'naive'
      ? 'No model beat the "price stays the same" baseline in backtests, so the forecast is the latest price.'
      : `Model "${chosen}" beat the naive baseline by ${Math.abs(evaluation.models.find((m) => m.name === chosen).vsNaive)}% MAE in ${bt.origins} backtest windows.`) +
    (calibrated ? ' The shaded band is the empirical 10-90% error range; promotions and stock changes can still move prices outside it.' : ' The band was not well calibrated out of sample, so confidence is low.');
  return { ...base, model: chosen, reliability: calibrated ? 'moderate' : 'low', note, points: asPoints(values, bands(rows, horizon)), evaluation };
}
