// Read model: turns the append-only snapshot log into daily series, statistics and
// market-level aggregates. Rebuilt only when the underlying data changes.
import { addDays, DAY_MS, dayStart, isoDay } from './clock.mjs';

const INDEX_DAYS = 120;
const pct = (a, b) => (b ? Math.round(((a - b) / b) * 1000) / 10 : null);

export function createMarket({ db, clock }) {
  let cached = null;

  function signature(today) {
    const r = db
      .prepare(
        `SELECT (SELECT MAX(id) FROM price_snapshots) AS s, (SELECT COUNT(*) FROM product_sources WHERE match_status = 'confirmed' AND active = 1) AS c,
                (SELECT MAX(id) FROM products) AS p, (SELECT COUNT(*) FROM products) AS pc`,
      )
      .get();
    return `${today}|${r.s}|${r.c}|${r.p}|${r.pc}`;
  }

  function build(today) {
    const stores = new Map(db.prepare('SELECT id, slug, name FROM stores').all().map((s) => [s.id, s]));
    const products = new Map();
    for (const p of db.prepare('SELECT * FROM products').all()) products.set(p.id, { ...p, attributes: JSON.parse(p.attributes), sources: [], perSource: new Map() });
    const sources = new Map();
    for (const s of db.prepare('SELECT * FROM product_sources').all()) {
      const p = products.get(s.product_id);
      const store = stores.get(s.store_id);
      const src = { id: s.id, storeId: s.store_id, store: store.name, storeSlug: store.slug, sku: s.sku, url: s.url, title: s.title, status: s.match_status, method: s.match_method, confidence: s.match_confidence, note: s.match_note, active: !!s.active, price: s.last_price_cents, available: s.last_available === 1, observedAt: s.last_observed_at };
      p.sources.push(src);
      sources.set(s.id, { src, daily: new Map() });
    }
    const rows = db
      .prepare(
        `SELECT s.source_id, s.observed_at, s.price_cents, s.list_price_cents, s.available FROM price_snapshots s
         JOIN product_sources ps ON ps.id = s.source_id WHERE ps.match_status = 'confirmed' ORDER BY s.source_id, s.observed_at`,
      )
      .all();
    for (const r of rows) sources.get(r.source_id).daily.set(r.observed_at.slice(0, 10), { p: r.price_cents, l: r.list_price_cents, a: r.available === 1 });

    for (const p of products.values()) {
      const confirmed = p.sources.filter((s) => s.status === 'confirmed');
      const starts = confirmed.map((s) => [...sources.get(s.id).daily.keys()][0]).filter(Boolean);
      p.dates = [];
      p.best = []; // aligned with dates; null when nothing is in stock that day
      p.byStore = new Map(); // sourceId -> aligned [{p,l,a}|null]
      if (!starts.length) continue;
      const first = starts.sort()[0];
      const n = Math.round((dayStart(today) - dayStart(first)) / DAY_MS);
      const carry = new Map();
      for (const s of confirmed) p.byStore.set(s.id, []);
      for (let i = 0; i <= n; i++) {
        const d = addDays(first, i);
        p.dates.push(d);
        let best = null;
        for (const s of confirmed) {
          const hit = sources.get(s.id).daily.get(d);
          if (hit) carry.set(s.id, hit);
          const v = carry.get(s.id) ?? null;
          p.byStore.get(s.id).push(v);
          if (v?.a && (best === null || v.p < best)) best = v.p;
        }
        p.best.push(best);
      }
      p.stats = statsFor(p);
    }
    return { today, stores, products, built: Date.now() };
  }

  function statsFor(p) {
    const pts = p.best.map((v, i) => ({ d: p.dates[i], v })).filter((x) => x.v !== null);
    const cur = p.best.at(-1);
    const current = cur ?? pts.at(-1)?.v ?? null;
    const last90 = pts.slice(-90);
    const vals = pts.map((x) => x.v);
    const at = (k) => {
      const i = p.best.length - 1 - k;
      return i >= 0 ? p.best[i] ?? [...p.best.slice(0, i)].reverse().find((v) => v !== null) ?? null : null;
    };
    const min = pts.reduce((m, x) => (x.v < m.v ? x : m), pts[0] ?? { v: null });
    const max = pts.reduce((m, x) => (x.v > m.v ? x : m), pts[0] ?? { v: null });
    const lo90 = last90.length ? Math.min(...last90.map((x) => x.v)) : null;
    const hi90 = last90.length ? Math.max(...last90.map((x) => x.v)) : null;
    const returns = [];
    for (let i = 1; i < vals.length; i++) returns.push(Math.log(vals[i] / vals[i - 1]));
    const mean = returns.reduce((s, r) => s + r, 0) / (returns.length || 1);
    const vol = returns.length > 5 ? Math.sqrt(returns.reduce((s, r) => s + (r - mean) ** 2, 0) / (returns.length - 1)) * 100 : null;
    const position = current !== null && hi90 !== null && hi90 > lo90 ? (current - lo90) / (hi90 - lo90) : null;
    return {
      current,
      inStock: cur !== null,
      min: min.v === null ? null : { price: min.v, date: min.d },
      max: max.v === null ? null : { price: max.v, date: max.d },
      min90: lo90,
      max90: hi90,
      avg90: last90.length ? Math.round(last90.reduce((s, x) => s + x.v, 0) / last90.length) : null,
      change7: current !== null && at(7) ? pct(current, at(7)) : null,
      change30: current !== null && at(30) ? pct(current, at(30)) : null,
      position: position === null ? null : Math.round(position * 100) / 100,
      atLow: current !== null && min.v !== null && pts.length >= 14 && current <= min.v,
      volatility: vol === null ? null : Math.round(vol * 100) / 100,
      days: pts.length,
    };
  }

  function model() {
    const today = isoDay(clock.now());
    const sig = signature(today);
    if (!cached || cached.sig !== sig) cached = { sig, data: build(today) };
    return cached.data;
  }

  const confirmedSources = (p) => p.sources.filter((s) => s.status === 'confirmed' && s.active);

  function summary(p) {
    const srcs = confirmedSources(p);
    const spark = p.best.slice(-30);
    const bestSrc = srcs.filter((s) => s.available).sort((a, b) => a.price - b.price)[0];
    return {
      id: p.id, name: p.name, brand: p.brand, model: p.model, category: p.category, image: p.image_url, gtin: p.gtin,
      price: p.stats?.current ?? null, inStock: p.stats?.inStock ?? false, bestStore: bestSrc?.store ?? null,
      stores: srcs.length, storesInStock: srcs.filter((s) => s.available).length,
      change7: p.stats?.change7 ?? null, change30: p.stats?.change30 ?? null, atLow: p.stats?.atLow ?? false,
      position: p.stats?.position ?? null, sparkline: spark,
    };
  }

  return {
    model,
    summary,
    confirmedSources,

    catalog({ q, category, store, sort = 'name', inStock, userId } = {}) {
      const m = model();
      const words = (q ?? '').toLowerCase().split(/\s+/).filter(Boolean);
      let list = [...m.products.values()].filter((p) => p.stats && confirmedSources(p).length);
      if (category) list = list.filter((p) => p.category === category);
      if (store) list = list.filter((p) => confirmedSources(p).some((s) => s.storeSlug === store));
      if (inStock) list = list.filter((p) => p.stats.inStock);
      if (words.length) list = list.filter((p) => words.every((w) => `${p.name} ${p.brand} ${p.model ?? ''} ${p.category}`.toLowerCase().includes(w)));
      const key = {
        name: (a, b) => a.name.localeCompare(b.name),
        price_asc: (a, b) => (a.stats.current ?? Infinity) - (b.stats.current ?? Infinity),
        price_desc: (a, b) => (b.stats.current ?? -Infinity) - (a.stats.current ?? -Infinity),
        drop: (a, b) => (a.stats.change30 ?? 0) - (b.stats.change30 ?? 0),
        rise: (a, b) => (b.stats.change30 ?? 0) - (a.stats.change30 ?? 0),
      }[sort] ?? ((a, b) => a.name.localeCompare(b.name));
      const tracked = userId ? new Set(db.prepare('SELECT DISTINCT wi.product_id FROM watchlist_items wi JOIN watchlists w ON w.id = wi.watchlist_id WHERE w.user_id = ?').all(userId).map((r) => r.product_id)) : new Set();
      return list.sort(key).map((p) => ({ ...summary(p), tracked: tracked.has(p.id) }));
    },

    categories() {
      const counts = new Map();
      for (const p of model().products.values()) if (p.stats && confirmedSources(p).length) counts.set(p.category, (counts.get(p.category) ?? 0) + 1);
      return [...counts].map(([name, products]) => ({ name, products })).sort((a, b) => a.name.localeCompare(b.name));
    },

    product(id) {
      const p = model().products.get(id);
      return p && p.stats ? p : null;
    },

    /** Daily history for charts. Prices are cents; stores are only confirmed, active listings. */
    history(id, days = 180) {
      const p = this.product(id);
      if (!p) return null;
      const from = Math.max(0, p.dates.length - days);
      const dates = p.dates.slice(from);
      const stores = confirmedSources(p).map((s) => ({
        sourceId: s.id, store: s.store, slug: s.storeSlug,
        points: p.byStore.get(s.id).slice(from).map((v, i) => (v ? { d: dates[i], p: v.p, l: v.l, a: v.a } : null)).filter(Boolean),
      }));
      return { dates, best: p.best.slice(from).map((v, i) => ({ d: dates[i], p: v })), stores };
    },

    /** Series fed to the forecaster: best in-stock price per day, observed days only. */
    forecastSeries(id) {
      const p = this.product(id);
      if (!p) return null;
      return p.best.map((v, i) => ({ date: p.dates[i], value: v / 100 })).filter((x) => x.value > 0 && Number.isFinite(x.value));
    },

    overview() {
      const m = model();
      // Valid as long as the read model is: a change of the data replaces both.
      if (m.overview) return m.overview;
      const prods = [...m.products.values()].filter((p) => p.stats && confirmedSources(p).length);
      const cats = [...new Set(prods.map((p) => p.category))].sort();

      // Price index per category: each product's best price relative to its own start of window.
      const dates = Array.from({ length: INDEX_DAYS }, (_, i) => addDays(m.today, i - INDEX_DAYS + 1));
      const indexFor = (list) =>
        dates.map((d) => {
          const vals = [];
          for (const p of list) {
            const i = p.dates.indexOf(d);
            if (i < 0) continue;
            const startIdx = Math.max(0, p.dates.indexOf(dates[0]));
            const base = p.best.slice(startIdx).find((v) => v !== null);
            const v = p.best[i] ?? p.best.slice(0, i).reverse().find((x) => x !== null);
            if (base && v) vals.push((v / base) * 100);
          }
          return vals.length ? Math.round((vals.reduce((s, v) => s + v, 0) / vals.length) * 100) / 100 : null;
        });
      const overall = indexFor(prods);
      const byCategory = cats.map((c) => {
        const series = indexFor(prods.filter((p) => p.category === c));
        const cur = series.at(-1);
        const w = series.at(-8);
        const mo = series.at(-31);
        return { category: c, products: prods.filter((p) => p.category === c).length, series, change7: cur && w ? pct(cur, w) : null, change30: cur && mo ? pct(cur, mo) : null };
      });

      // Store competitiveness: average premium over the cheapest in-stock price, per category.
      const storeAgg = new Map();
      for (const p of prods) {
        const live = confirmedSources(p).filter((s) => s.available);
        if (live.length < 2) continue;
        const best = Math.min(...live.map((s) => s.price));
        for (const s of live) {
          const a = storeAgg.get(s.store) ?? { store: s.store, slug: s.storeSlug, wins: 0, n: 0, premium: new Map() };
          a.n += 1;
          if (s.price === best) a.wins += 1;
          const pc = a.premium.get(p.category) ?? { sum: 0, n: 0 };
          pc.sum += (s.price / best - 1) * 100;
          pc.n += 1;
          a.premium.set(p.category, pc);
          storeAgg.set(s.store, a);
        }
      }
      const storeStats = db.prepare('SELECT s.id, s.name, s.slug, COUNT(ps.id) AS listings, SUM(ps.last_available) AS inStock FROM stores s LEFT JOIN product_sources ps ON ps.store_id = s.id AND ps.match_status = \'confirmed\' AND ps.active = 1 GROUP BY s.id').all();
      const storeRows = storeStats.map((s) => {
        const a = storeAgg.get(s.name);
        return {
          store: s.name, slug: s.slug, listings: s.listings, availability: s.listings ? Math.round(((s.inStock ?? 0) / s.listings) * 100) : null,
          cheapestShare: a && a.n ? Math.round((a.wins / a.n) * 100) : null,
          premiumByCategory: Object.fromEntries(cats.map((c) => [c, a?.premium.get(c) ? Math.round((a.premium.get(c).sum / a.premium.get(c).n) * 10) / 10 : null])),
        };
      });

      const movers = prods.filter((p) => p.stats.change7 !== null).map((p) => ({ ...summary(p), change: p.stats.change7 }));
      const drops = movers.filter((x) => x.change < 0).sort((a, b) => a.change - b.change).slice(0, 5);
      const rises = movers.filter((x) => x.change > 0).sort((a, b) => b.change - a.change).slice(0, 5);
      const atLow = prods.filter((p) => p.stats.atLow && p.stats.inStock).map(summary);
      const volatile = prods.filter((p) => p.stats.volatility !== null).sort((a, b) => b.stats.volatility - a.stats.volatility).slice(0, 5).map((p) => ({ ...summary(p), volatility: p.stats.volatility }));
      const outOfStock = prods.filter((p) => !p.stats.inStock).map(summary);

      const snaps = db.prepare('SELECT COUNT(*) AS n FROM price_snapshots').get().n;
      const reviews = db.prepare("SELECT COUNT(*) AS n FROM product_sources WHERE match_status = 'review'").get().n;
      return (m.overview = {
        asOf: m.today, dates,
        kpis: {
          products: prods.length, stores: storeStats.length, snapshots: snaps, reviewQueue: reviews,
          indexChange7: overall.at(-1) && overall.at(-8) ? pct(overall.at(-1), overall.at(-8)) : null,
          indexChange30: overall.at(-1) && overall.at(-31) ? pct(overall.at(-1), overall.at(-31)) : null,
          atLow: atLow.length, outOfStock: outOfStock.length,
        },
        index: overall, categories: byCategory, stores: storeRows, drops, rises, atLow, volatile, outOfStock,
        insights: insights({ drops, rises, atLow, volatile, outOfStock, byCategory, storeRows }),
      });
    },

    /** Category index moves for market alerts. */
    categoryMoves(days = 7) {
      const o = this.overview();
      return o.categories.map((c) => ({ category: c.category, changePct: days === 7 ? c.change7 : c.change30 })).filter((c) => c.changePct !== null);
    },
  };
}

function insights({ drops, rises, atLow, volatile, outOfStock, byCategory, storeRows }) {
  const out = [];
  const money = (c) => `$${(c / 100).toFixed(2)}`;
  const sorted = [...byCategory].filter((c) => c.change30 !== null).sort((a, b) => a.change30 - b.change30);
  if (sorted.length) {
    const f = sorted[0];
    const r = sorted.at(-1);
    out.push({ kind: 'category', tone: f.change30 < 0 ? 'good' : 'neutral', title: `${f.category} is the cheapest-moving category`, body: `Its price index is ${f.change30 > 0 ? '+' : ''}${f.change30}% over 30 days${r !== f ? `, while ${r.category} is ${r.change30 > 0 ? '+' : ''}${r.change30}%` : ''}.` });
  }
  if (drops[0]) out.push({ kind: 'drop', tone: 'good', productId: drops[0].id, title: `${drops[0].name} fell ${Math.abs(drops[0].change)}% this week`, body: `Now ${money(drops[0].price)} at ${drops[0].bestStore}.` });
  if (rises[0]) out.push({ kind: 'rise', tone: 'warn', productId: rises[0].id, title: `${rises[0].name} rose ${rises[0].change}% this week`, body: `Now ${money(rises[0].price)}. Consider waiting unless you need it.` });
  if (atLow.length) out.push({ kind: 'low', tone: 'good', title: `${atLow.length} product${atLow.length > 1 ? 's' : ''} at a record low`, body: atLow.slice(0, 3).map((p) => p.name).join(', ') + (atLow.length > 3 ? '...' : '') });
  const leader = [...storeRows].filter((s) => s.cheapestShare !== null).sort((a, b) => b.cheapestShare - a.cheapestShare)[0];
  if (leader) out.push({ kind: 'store', tone: 'neutral', title: `${leader.store} is cheapest on ${leader.cheapestShare}% of comparisons`, body: 'Share of products where it holds the lowest in-stock price among stores that stock them.' });
  if (volatile[0]) out.push({ kind: 'volatile', tone: 'warn', productId: volatile[0].id, title: `${volatile[0].name} has the most volatile price`, body: `Daily moves average ${volatile[0].volatility}% (log-return std dev). Promotions make timing matter.` });
  if (outOfStock.length) out.push({ kind: 'stock', tone: 'warn', title: `${outOfStock.length} product${outOfStock.length > 1 ? 's are' : ' is'} out of stock everywhere`, body: outOfStock.slice(0, 3).map((p) => p.name).join(', ') });
  return out;
}
