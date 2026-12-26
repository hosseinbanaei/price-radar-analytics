import { $, esc, html, money, pct, raw, tone } from '../ui.mjs';
import { lineChart, polarChart, sparkline } from '../charts.mjs';

export const CAT_COLORS = { Laptops: 'var(--cyan)', Phones: 'var(--magenta)', Audio: 'var(--amber)', Monitors: 'var(--phosphor)', 'Smart Home': 'var(--violet)' };
export const STORE_COLORS = ['#4cc9f0', '#ffb703', '#f15bb5', '#9dff6a', '#b69cff'];
const catColor = (c) => CAT_COLORS[c] ?? '#9bb3ac';

const hash = (n) => {
  const x = Math.sin(n * 12.9898) * 43758.5453;
  return x - Math.floor(x);
};

function scope(products, categories) {
  const S = 400;
  const c = S / 2;
  const R = 172;
  const sectors = categories.length || 1;
  const blips = products.filter((p) => p.position != null).map((p) => {
    const si = Math.max(0, categories.indexOf(p.category));
    const a = -Math.PI / 2 + ((si + 0.1 + hash(p.id) * 0.8) / sectors) * Math.PI * 2;
    const r = R * (0.1 + 0.88 * p.position);
    const col = p.change7 == null || Math.abs(p.change7) < 0.5 ? '#4cc9f0' : p.change7 < 0 ? '#7be38a' : '#ff7a66';
    return `<a href="#/product/${p.id}"><circle class="blip" cx="${(c + Math.cos(a) * r).toFixed(1)}" cy="${(c + Math.sin(a) * r).toFixed(1)}" r="${p.atLow ? 6 : 4.5}" fill="${col}" stroke="${p.atLow ? '#9dff6a' : '#071012'}" stroke-width="${p.atLow ? 2 : 1.2}"><title>${esc(p.name)}: ${money(p.price)} (${pct(p.change7)} 7d)</title></circle></a>`;
  }).join('');
  const rings = [0.25, 0.5, 0.75, 1].map((f) => `<circle cx="${c}" cy="${c}" r="${R * f}" fill="none" stroke="var(--line2)" stroke-dasharray="${f === 1 ? '0' : '2 5'}"/>`).join('');
  const spokes = categories.map((cat, i) => {
    const a0 = -Math.PI / 2 + (i / sectors) * Math.PI * 2;
    const am = a0 + Math.PI / sectors;
    return `<line x1="${c}" y1="${c}" x2="${c + Math.cos(a0) * R}" y2="${c + Math.sin(a0) * R}" stroke="var(--line)"/><text x="${c + Math.cos(am) * (R + 20)}" y="${c + Math.sin(am) * (R + 20) + 3}" text-anchor="middle" class="tick" fill="${catColor(cat)}">${esc(cat)}</text>`;
  }).join('');
  return `<svg class="scope" viewBox="-30 -10 ${S + 60} ${S + 20}" role="group" aria-label="Price position scope: each dot is a product. Closer to the centre means cheaper relative to its own 90 day range.">
    <defs><radialGradient id="sw"><stop offset="0" stop-color="#9dff6a" stop-opacity=".0"/><stop offset="1" stop-color="#9dff6a" stop-opacity=".22"/></radialGradient></defs>
    ${rings}${spokes}<g class="sweep"><path d="M${c},${c} L${c},${c - R} A${R},${R} 0 0 1 ${c + R * Math.sin(0.7)},${c - R * Math.cos(0.7)}Z" fill="url(#sw)"/></g>
    <circle cx="${c}" cy="${c}" r="3" fill="var(--phosphor)"/>${blips}</svg>`;
}

const kpi = (label, v, sub) => html`<div class="kpi"><div class="label">${label}</div><div class="v">${v}</div><div class="s">${sub}</div></div>`;
const delta = (v) => html`<span class="delta ${tone(v)}">${pct(v)}</span>`;

const moverRow = (p, k) => html`<div class="row"><div class="t"><a href="#/product/${p.id}">${p.name}</a><span class="muted" style="font-size:12px">${p.category} · ${p.bestStore ?? 'out of stock'}</span></div>${raw(sparkline(p.sparkline, { color: k < 0 ? 'var(--good)' : 'var(--bad)' }))}<div style="text-align:right"><div class="num">${money(p.price)}</div>${delta(p.change ?? p.change7)}</div></div>`;

export default async function (rootEl, { api }) {
  const [o, cat] = await Promise.all([api('/overview'), api('/products')]);
  const k = o.kpis;
  const cats = o.categories.map((c) => c.category);
  rootEl.innerHTML = html`<div class="stack">
    <div class="kpis">
      ${kpi('Price index 7d', delta(k.indexChange7), 'all tracked products')}
      ${kpi('Price index 30d', delta(k.indexChange30), 'best in-stock price')}
      ${kpi('Products', k.products, `${k.stores} stores`)}
      ${kpi('Record lows', k.atLow, 'right now')}
      ${kpi('Out of stock', k.outOfStock, 'everywhere')}
      ${kpi('Observations', k.snapshots.toLocaleString('en-US'), 'append-only history')}
    </div>
    <div class="grid g2">
      <section class="panel"><header><h2>Market price index</h2><span class="label">100 = start of window</span></header>
        <div class="chart" id="idx"></div><div class="legend" id="idxlegend"></div></section>
      <section class="panel"><header><h2>Price position scope</h2><span class="label">dot = product</span></header>
        <div class="scope-wrap">${raw(scope(cat.products, cats))}</div>
        <p class="note" style="margin-top:8px">Centre = cheapest in its own 90 day range, rim = most expensive. <span class="down">Green</span> fell this week, <span class="up">red</span> rose, ringed dots are record lows.</p></section>
    </div>
    <section class="panel"><header><h2>Insights</h2><span class="label">as of ${o.asOf}</span></header>
      <div class="insights">${o.insights.map((i) => html`<div class="insight ${i.tone}"><b>${i.productId ? raw(html`<a href="#/product/${i.productId}">${i.title}</a>`.s) : i.title}</b><span>${i.body}</span></div>`)}</div></section>
    <div class="grid gh">
      <section class="panel"><header><h2>Store competitiveness</h2><span class="label">premium over cheapest</span></header>
        <div class="grid" style="grid-template-columns:minmax(0,1fr) minmax(0,1fr);align-items:center"><div id="polar"></div>
        <div class="bars">${o.stores.map((s, i) => html`<div><div class="label"><i class="dot" style="background:${STORE_COLORS[i % 5]}"></i>${s.store}</div>
          <div class="bar ${s.cheapestShare === Math.max(...o.stores.map((x) => x.cheapestShare ?? 0)) ? 'win' : ''}"><span>cheapest</span><span class="b"><i style="width:${s.cheapestShare ?? 0}%"></i></span><b>${s.cheapestShare ?? '-'}%</b></div>
          <div class="bar"><span>in stock</span><span class="b"><i style="width:${s.availability ?? 0}%;background:var(--violet)"></i></span><b>${s.availability ?? '-'}%</b></div></div>`)}</div></div>
        <p class="note">Axis value is how much more the store charges than the cheapest in-stock store, averaged per category. Closer to the centre is better.</p></section>
      <section class="panel"><header><h2>Biggest moves this week</h2></header>
        <div class="rows">${o.drops.slice(0, 3).map((p) => moverRow(p, -1))}${o.rises.slice(0, 3).map((p) => moverRow(p, 1))}${!o.drops.length && !o.rises.length ? raw('<p class="empty">Not enough history yet.</p>') : ''}</div></section>
    </div>
    ${o.atLow.length ? html`<section class="panel"><header><h2>At a record low</h2><span class="label">${o.atLow.length} products</span></header><div class="rows">${o.atLow.slice(0, 6).map((p) => moverRow({ ...p, change: p.change7 }, -1))}</div></section>` : ''}
  </div>`.s;

  const active = new Set(['All']);
  const series = () => [
    { id: 'All', label: 'All products', color: '#f2fff7', width: 2.6, points: o.dates.map((d, i) => ({ x: d, y: o.index[i] })).filter((p) => p.y != null) },
    ...o.categories.map((c) => ({ id: c.category, label: c.category, color: catColor(c.category), hidden: !active.has(c.category), width: 1.6, points: o.dates.map((d, i) => ({ x: d, y: c.series[i] })).filter((p) => p.y != null) })),
  ];
  const chart = lineChart($('#idx', rootEl), { series: series(), height: 300, yFormat: (v) => v.toFixed(1), label: 'Market price index over the last 120 days', yWidth: 48 });
  $('#idxlegend', rootEl).innerHTML = [{ category: 'All' }, ...o.categories].map((c) => `<button class="pill" aria-pressed="${active.has(c.category)}" data-c="${esc(c.category)}"><i style="background:${c.category === 'All' ? '#f2fff7' : catColor(c.category)}"></i>${esc(c.category)}${c.change30 != null ? ` <span class="${tone(c.change30)} num">${pct(c.change30)}</span>` : ''}</button>`).join('');
  $('#idxlegend', rootEl).addEventListener('click', (e) => {
    const b = e.target.closest('button[data-c]');
    if (!b) return;
    const c = b.dataset.c;
    if (active.has(c)) active.delete(c);
    else active.add(c);
    b.setAttribute('aria-pressed', active.has(c));
    chart.update({ series: series() });
  });
  polarChart($('#polar', rootEl), { axes: cats, size: 280, series: o.stores.map((s, i) => ({ label: s.store, color: STORE_COLORS[i % 5], values: cats.map((c) => s.premiumByCategory[c]) })), fmt: (v) => `+${v}%` });
  return () => chart.destroy();
}
