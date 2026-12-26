import { $, $$, ago, dateLabel, esc, html, icon, money, pct, raw, tone } from '../ui.mjs';
import { lineChart } from '../charts.mjs';
import { STORE_COLORS } from './overview.mjs';

const RULE_LABEL = { price_drop: 'Price drop', price_increase: 'Price increase', target_price: 'Target price', back_in_stock: 'Back in stock', market_move: 'Market move' };
const RULE_HINT = { price_drop: 'Percent fall', price_increase: 'Percent rise', target_price: 'Target in dollars', back_in_stock: '', market_move: '' };
const RELIABILITY = { insufficient: ['bad', 'Insufficient history'], low: ['warn', 'Low reliability'], moderate: ['info', 'Moderate reliability'] };

export default async function (rootEl, { api, toast, go }, route) {
  const id = Number(route.arg);
  const [p, hist, wl] = await Promise.all([api(`/products/${id}`), api(`/products/${id}/history`, { query: { days: 730 } }), api('/watchlists')]);
  const forecastP = api(`/products/${id}/forecast`).catch((e) => ({ error: e.message }));
  const st = p.stats;
  const storeColor = new Map(hist.stores.map((s, i) => [s.slug, STORE_COLORS[i % STORE_COLORS.length]]));
  const lastDate = hist.dates.at(-1);

  const state = { range: 90, forecast: true, hidden: new Set() };
  let chart = null;
  let fc = null;
  const lists = wl.watchlists;

  rootEl.innerHTML = html`<div class="stack">
    <div class="phead"><img src="${p.image ?? ''}" alt="">
      <div><div class="label">${p.brand} · ${p.category}</div><h2 style="font-size:22px;margin:2px 0 8px">${p.name}</h2>
        <div style="display:flex;gap:8px;flex-wrap:wrap">${p.atLow ? raw('<span class="chip good">record low</span>') : ''}${st.inStock ? '' : raw('<span class="chip bad">out of stock</span>')}
        ${p.gtin ? raw(`<span class="chip">GTIN ${esc(p.gtin)}</span>`) : ''}<span class="chip">${p.stores} store${p.stores === 1 ? '' : 's'}</span>${p.sources.some((s) => s.status === 'review') ? raw('<span class="chip warn">match in review</span>') : ''}</div></div>
      <div class="actions" id="track"></div></div>
    <div class="grid g2">
      <section class="panel"><header><h2>Price history</h2>
        <div class="seg" id="range" role="group" aria-label="Range">${[30, 90, 180, 730].map((d) => html`<button aria-pressed="${d === state.range}" data-d="${d}">${d === 730 ? 'All' : `${d}d`}</button>`)}</div></header>
        <div class="chart" id="chart"></div>
        <div class="legend" id="legend"></div></section>
      <section class="panel"><div class="label">Best price now</div>
        <div class="hero-price">${st.current == null ? 'n/a' : money(st.current)}</div>
        <div class="muted" style="margin:6px 0 2px">${p.cheapest ? html`at <b style="color:var(--text)">${p.cheapest.store}</b>${p.spread != null ? ` · stores differ by up to ${p.spread}%` : ''}` : 'No store has it in stock.'}</div>
        <div style="display:flex;gap:14px;margin-top:10px" class="mono"><span>7d <span class="delta ${tone(st.change7)}">${pct(st.change7)}</span></span><span>30d <span class="delta ${tone(st.change30)}">${pct(st.change30)}</span></span></div>
        <div class="range" aria-hidden="true">${st.position != null ? raw(`<i style="left:${Math.round(st.position * 100)}%"></i>`) : ''}</div>
        <div style="display:flex;justify-content:space-between" class="mono muted"><span>90d low ${money(st.min90)}</span><span>90d high ${money(st.max90)}</span></div>
        <p class="note" style="margin-top:10px">${st.position == null ? 'Not enough range yet.' : st.position <= 0.15 ? 'Near the bottom of its 90 day range.' : st.position >= 0.85 ? 'Near the top of its 90 day range.' : `About ${Math.round(st.position * 100)}% of the way up its 90 day range.`}</p>
        <table style="margin-top:8px"><tbody>
          <tr><td class="muted">All-time low</td><td class="num">${money(st.min?.price)}</td><td class="muted num">${st.min ? dateLabel(st.min.date) : ''}</td></tr>
          <tr><td class="muted">All-time high</td><td class="num">${money(st.max?.price)}</td><td class="muted num">${st.max ? dateLabel(st.max.date) : ''}</td></tr>
          <tr><td class="muted">90d average</td><td class="num">${money(st.avg90)}</td><td></td></tr>
          <tr><td class="muted">Daily volatility</td><td class="num">${st.volatility == null ? '-' : `${st.volatility}%`}</td><td class="muted num">${st.days} days</td></tr></tbody></table></section>
    </div>
    <section class="panel" id="fc"><header><h2>Forecast</h2></header><p class="loading">Running backtests...</p></section>
    <section class="panel"><header><h2>Store comparison</h2><span class="label">${p.sources.length} listing${p.sources.length === 1 ? '' : 's'}</span></header>
      <div class="scroll" tabindex="0" role="region" aria-label="Store comparison"><table><thead><tr><th>Store</th><th class="num">Price</th><th>Stock</th><th>Match</th><th>Observed</th><th><span class="sr">Link</span></th></tr></thead><tbody>
      ${[...p.sources].sort((a, b) => (a.price ?? 1e12) - (b.price ?? 1e12)).map((s) => html`<tr><td><i class="dot" style="background:${storeColor.get(s.slug) ?? 'var(--faint)'}"></i>${s.store}<div class="muted" style="font-size:12px">${s.title}</div></td>
        <td class="num"><b>${money(s.price)}</b>${p.cheapest?.id === s.id ? raw(' <span class="chip good">lowest</span>') : ''}</td>
        <td>${s.available ? raw('<span class="down">In stock</span>') : raw('<span class="up">Out of stock</span>')}</td>
        <td>${s.status === 'review' ? raw('<span class="chip warn">review</span>') : html`<span class="muted">${s.method}</span>`}</td>
        <td class="muted">${ago(s.observedAt, `${hist.dates.at(-1)}T23:59:59Z`)}</td><td>${/^https?:/.test(s.url) ? html`<a href="${s.url}" target="_blank" rel="noopener noreferrer">Open ${icon('external')}</a>` : ''}</td></tr>`)}
      </tbody></table></div></section>
    <section class="panel"><header><h2>Alerts for this product</h2></header><div id="rules"></div>
      <form id="newrule" class="form-row" style="margin-top:12px"><div class="field"><label for="rt">Alert me on</label><select id="rt">${Object.entries(RULE_LABEL).filter(([k]) => k !== 'market_move').map(([k, v]) => html`<option value="${k}">${v}</option>`)}</select></div>
      <div class="field" id="thf"><label for="th" id="thl">Percent fall</label><input id="th" type="number" step="0.01" min="0.01" value="5"></div><button class="btn primary" type="submit">${icon('plus')} Add alert</button></form></section></div>`.s;

  // ---- chart ----
  const dollars = (c) => (c == null ? null : c / 100);
  const buildSeries = () => {
    const from = state.range >= 730 ? 0 : Math.max(0, hist.dates.length - state.range);
    const start = hist.dates[from];
    const inRange = (pt) => pt.d >= start;
    const series = hist.stores.map((s) => ({ id: s.slug, label: s.store, color: storeColor.get(s.slug), step: true, width: 1.4, opacity: 0.8, hidden: state.hidden.has(s.slug), points: s.points.filter(inRange).map((pt) => ({ x: pt.d, y: dollars(pt.p) })) }));
    const best = hist.best.filter((b) => b.p != null && inRange(b));
    series.push({ id: 'best', label: 'Best in-stock price', color: '#f2fff7', width: 2.6, step: true, points: best.map((b) => ({ x: b.d, y: dollars(b.p) })) });
    const bands = [];
    if (state.forecast && fc && fc.points?.length && best.length) {
      series.push({ id: 'fc', label: `Forecast (${fc.model})`, color: 'var(--violet)', dashed: true, width: 2, points: [{ x: best.at(-1).d, y: dollars(best.at(-1).p) }, ...fc.points.map((q) => ({ x: q.date, y: q.value }))] });
      if (fc.points[0].lo != null) bands.push({ color: '#b69cff', points: fc.points.map((q) => ({ x: q.date, lo: q.lo, hi: q.hi })) });
    }
    const vals = best.map((b) => b.p);
    const lo = best.find((b) => b.p === Math.min(...vals));
    const hi = best.find((b) => b.p === Math.max(...vals));
    const markers = vals.length > 3 ? [{ x: lo.d, y: dollars(lo.p), color: '#7be38a', label: `Low ${money(lo.p)} on ${lo.d}` }, { x: hi.d, y: dollars(hi.p), color: '#ff7a66', label: `High ${money(hi.p)} on ${hi.d}` }] : [];
    return { series, bands, markers };
  };
  const paint = () => {
    const { series, bands, markers } = buildSeries();
    const opts = { series, bands, markers, today: state.forecast && fc?.points?.length ? lastDate : null, height: 340, yFormat: (v) => `$${v.toLocaleString('en-US', { maximumFractionDigits: v < 100 ? 2 : 0 })}`, label: `Price history of ${p.name}` };
    if (chart) chart.update(opts);
    else chart = lineChart($('#chart', rootEl), opts);
    $('#legend', rootEl).innerHTML = hist.stores.map((s) => `<button class="pill" data-s="${esc(s.slug)}" aria-pressed="${!state.hidden.has(s.slug)}"><i style="background:${storeColor.get(s.slug)}"></i>${esc(s.store)}</button>`).join('') +
      `<span class="pill" style="cursor:default"><i style="background:#f2fff7"></i>Best price</span>` +
      (fc?.points?.length ? `<button class="pill" data-fc="1" aria-pressed="${state.forecast}"><i style="background:var(--violet)"></i>Forecast</button>` : '');
  };
  paint();
  $('#range', rootEl).addEventListener('click', (e) => {
    const b = e.target.closest('button[data-d]');
    if (!b) return;
    state.range = Number(b.dataset.d);
    $$('#range button', rootEl).forEach((x) => x.setAttribute('aria-pressed', x === b));
    paint();
  });
  $('#legend', rootEl).addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.fc) state.forecast = !state.forecast;
    else if (state.hidden.has(b.dataset.s)) state.hidden.delete(b.dataset.s);
    else state.hidden.add(b.dataset.s);
    paint();
  });

  // ---- tracking ----
  const renderTrack = () => {
    const inLists = lists.filter((l) => l.items.some((i) => i.id === id));
    $('#track', rootEl).innerHTML = html`<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
      ${inLists.map((l) => html`<span class="chip good">${icon('check')} ${l.name}<button class="btn sm" data-rm="${l.id}" aria-label="Remove from ${l.name}" style="padding:0 6px;margin-left:4px">${icon('x')}</button></span>`)}
      ${lists.length ? html`<select id="wlsel" aria-label="Watchlist" style="width:auto">${lists.filter((l) => !inLists.includes(l)).map((l) => html`<option value="${l.id}">${l.name}</option>`)}</select>` : ''}
      <button class="btn primary" id="addwl" ${lists.length && lists.every((l) => inLists.includes(l)) ? 'disabled' : ''}>${icon('plus')} Track</button></div>`.s;
  };
  renderTrack();
  $('#track', rootEl).addEventListener('click', async (e) => {
    try {
      const rm = e.target.closest('[data-rm]');
      if (rm) {
        await api(`/watchlists/${rm.dataset.rm}/items/${id}`, { method: 'DELETE' });
        toast('Removed from watchlist');
        return go(`#/product/${id}`);
      }
      if (e.target.closest('#addwl')) {
        let target = Number($('#wlsel', rootEl)?.value);
        if (!target) target = (await api('/watchlists', { method: 'POST', body: { name: 'My watchlist' } })).id;
        await api(`/watchlists/${target}/items/${id}`, { method: 'PUT' });
        toast('Added to watchlist', 'success');
        go(`#/product/${id}`);
      }
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  // ---- alerts ----
  const drawRules = (rules) => {
    $('#rules', rootEl).innerHTML = rules.length
      ? html`<div class="rows">${rules.map((r) => html`<div class="row"><div class="t"><span class="n">${RULE_LABEL[r.type]}${r.threshold != null ? ` · ${r.type === 'target_price' ? `$${r.threshold}` : `${r.threshold}%`}` : ''}</span></div>
        <button class="btn sm" data-toggle="${r.id}" data-on="${r.enabled}">${r.enabled ? 'Enabled' : 'Paused'}</button><button class="btn sm danger" data-del="${r.id}" aria-label="Delete alert">${icon('x')}</button></div>`)}</div>`.s
      : '<p class="muted">No alerts for this product yet.</p>';
  };
  drawRules(p.rules);
  const reloadRules = async () => drawRules((await api(`/products/${id}`)).rules);
  $('#rules', rootEl).addEventListener('click', async (e) => {
    try {
      const t = e.target.closest('[data-toggle]');
      const d = e.target.closest('[data-del]');
      if (t) await api(`/alert-rules/${t.dataset.toggle}`, { method: 'PATCH', body: { enabled: t.dataset.on !== 'true' } });
      else if (d) await api(`/alert-rules/${d.dataset.del}`, { method: 'DELETE' });
      else return;
      reloadRules();
    } catch (err) {
      toast(err.message, 'error');
    }
  });
  const syncType = () => {
    const t = $('#rt', rootEl).value;
    $('#thf', rootEl).hidden = t === 'back_in_stock';
    $('#thl', rootEl).textContent = RULE_HINT[t];
    $('#th', rootEl).value = t === 'target_price' ? Math.floor((st.current ?? 0) * 0.93 / 100) : 5;
  };
  $('#rt', rootEl).addEventListener('change', syncType);
  $('#newrule', rootEl).addEventListener('submit', async (e) => {
    e.preventDefault();
    const type = $('#rt', rootEl).value;
    try {
      await api('/alert-rules', { method: 'POST', body: { type, productId: id, ...(type === 'back_in_stock' ? {} : { threshold: Number($('#th', rootEl).value) }) } });
      toast('Alert created', 'success');
      reloadRules();
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  // ---- forecast (loaded after first paint) ----
  forecastP.then((f) => {
    const box = $('#fc', rootEl);
    if (!box) return;
    if (f.error) {
      box.innerHTML = html`<header><h2>Forecast</h2></header><p class="muted">${f.error}</p>`.s;
      return;
    }
    fc = f;
    const [cls, label] = RELIABILITY[f.reliability] ?? ['', f.reliability];
    const ev = f.evaluation;
    const end = f.points.at(-1);
    const naive = ev?.models.find((m) => m.name === 'naive');
    const maxMae = ev ? Math.max(...ev.models.map((m) => m.mae ?? 0)) : 1;
    box.innerHTML = html`<header><h2>Forecast · next ${f.horizon} days</h2><span class="chip ${cls}">${label}</span><span class="chip violet">model: ${f.model}</span></header>
      <div class="grid gh"><div>
        ${end ? html`<div class="label">Projected ${end.date}</div><div class="hero-price" style="font-size:30px">${money(Math.round(end.value * 100))}</div>
          <div class="mono muted">${end.lo != null ? `80% range ${money(Math.round(end.lo * 100))} - ${money(Math.round(end.hi * 100))}` : 'no uncertainty band: too little data to calibrate one'}</div>` : ''}
        <p class="note ${f.reliability === 'moderate' ? '' : 'warn'}" style="margin-top:12px">${f.note}</p>
        <p class="note" style="margin-top:8px">Trend (last 28 days): <b>${f.trend.direction}</b>${f.trend.pctPerWeek != null ? ` (${pct(f.trend.pctPerWeek, { digits: 2 })} per week${f.trend.confident ? '' : ', not statistically clear'})` : ''}. History used: ${f.history.days} days${f.history.imputed ? `, ${f.history.imputed} gap days carried forward` : ''}${f.history.cleaned ? `, ${f.history.cleaned} outlier${f.history.cleaned > 1 ? 's' : ''} smoothed` : ''}. The dashed line and shaded band on the chart are predictions, not observations.</p></div>
        <div>${ev ? html`<div class="label" style="margin-bottom:8px">Backtest · ${ev.origins} rolling windows · mean absolute error (lower is better)</div>
          <div class="bars">${ev.models.map((m) => html`<div class="bar ${m.name === ev.chosen ? 'win' : ''}"><span>${m.name}</span><span class="b"><i style="width:${m.mae == null ? 0 : Math.round((m.mae / maxMae) * 100)}%"></i></span><b>${m.mae == null ? '-' : `$${m.mae}`}</b></div>`)}</div>
          <p class="muted" style="font-size:12px;margin:10px 0 0">${naive?.mae != null ? `Baseline "naive" (price stays the same) misses by $${naive.mae} on average. ` : ''}${ev.coverage80 != null ? `Out-of-sample coverage of the 80% band: ${Math.round(ev.coverage80 * 100)}%.` : ''}</p>` : html`<p class="muted">No backtest possible with this much history.</p>`}</div></div>`.s;
    paint();
  });

  syncType();
  return () => chart?.destroy();
}
