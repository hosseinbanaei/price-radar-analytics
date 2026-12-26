import test from 'node:test';
import assert from 'node:assert/strict';
import { backtest, detectTrend, forecast, preprocess } from '../server/forecast/index.mjs';
import { addDays } from '../server/clock.mjs';

function rng(seed) {
  let a = seed;
  return () => {
    a = (a * 1664525 + 1013904223) % 4294967296;
    return a / 4294967296;
  };
}
const series = (n, fn) => Array.from({ length: n }, (_, i) => ({ date: addDays('2026-01-01', i), value: fn(i) }));

test('preprocess fills gaps and smooths isolated spikes', () => {
  const pts = series(20, () => 100).filter((p) => p.date !== '2026-01-06');
  pts[9].value = 900;
  const r = preprocess(pts);
  assert.equal(r.values.length, 20);
  assert.equal(r.imputed, 1);
  assert.equal(r.cleaned, 1);
  assert.ok(r.values.every((v) => v === 100));
});

test('short history yields a flat placeholder with no band and says so', () => {
  const f = forecast(series(10, () => 50));
  assert.equal(f.reliability, 'insufficient');
  assert.equal(f.model, 'naive');
  assert.ok(f.points.every((p) => p.value === 50 && p.lo === null && p.hi === null));
  assert.match(f.note, /placeholder/);
});

test('empty history is handled', () => {
  const f = forecast([]);
  assert.equal(f.reliability, 'insufficient');
  assert.deepEqual(f.points, []);
});

test('a steady trend is detected and a trend model beats the naive baseline', () => {
  const r = rng(1);
  const f = forecast(series(120, (i) => 200 - i * 0.5 + (r() - 0.5)));
  assert.equal(f.trend.direction, 'falling');
  assert.notEqual(f.model, 'naive');
  const naive = f.evaluation.models.find((m) => m.name === 'naive');
  const chosen = f.evaluation.models.find((m) => m.name === f.model);
  assert.ok(chosen.mae < naive.mae);
  assert.ok(f.points.at(-1).value < f.points[0].value);
});

test('on a random walk the naive baseline is kept and nothing is overclaimed', () => {
  const r = rng(7);
  let v = 100;
  const f = forecast(series(150, () => (v += (r() - 0.5) * 2)));
  assert.equal(f.model, 'naive');
  assert.match(f.note, /No model beat/);
});

test('intervals are ordered, positive, and calibrated out of sample on stationary noise', () => {
  const r = rng(3);
  const f = forecast(series(200, () => 100 + (r() - 0.5) * 10));
  assert.equal(f.reliability, 'moderate');
  for (const p of f.points) {
    assert.ok(p.lo <= p.value && p.value <= p.hi, JSON.stringify(p));
    assert.ok(p.lo > 0 && Number.isFinite(p.hi));
  }
  assert.ok(f.evaluation.coverage80 >= 0.65 && f.evaluation.coverage80 <= 0.95, `coverage ${f.evaluation.coverage80}`);
});

test('bands never narrow as the horizon grows', () => {
  const r = rng(11);
  const f = forecast(series(160, () => 100 + (r() - 0.5) * 20));
  for (let i = 1; i < f.points.length; i++) {
    assert.ok(f.points[i].hi - f.points[i].lo >= f.points[i - 1].hi - f.points[i - 1].lo - 0.011);
  }
});

test('backtest uses only past data for each origin', () => {
  const calls = [];
  const spy = (y, h) => {
    calls.push(y.length);
    return Array(h).fill(y.at(-1));
  };
  const bt = backtest(Array.from({ length: 80 }, (_, i) => i), { models: { naive: spy }, horizon: 14 });
  assert.ok(bt.origins >= 4);
  assert.ok(calls.every((n) => n <= 80 - 14));
});

test('trend detection calls a flat series flat', () => {
  const r = rng(5);
  assert.equal(detectTrend(Array.from({ length: 40 }, () => 100 + (r() - 0.5))).direction, 'flat');
});
