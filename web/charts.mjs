// Dependency-free SVG charts. All of them draw to a string or into an element and
// are keyboard/screen-reader friendly via aria-label summaries.
import { esc } from './ui.mjs';

const DAY = 86_400_000;
const ts = (d) => (typeof d === 'number' ? d : Date.parse(d.length === 10 ? `${d}T00:00:00Z` : d));

function niceTicks(min, max, count = 5) {
  if (min === max) return [min];
  const span = max - min;
  const raw = span / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw);
  const out = [];
  for (let v = Math.ceil(min / step) * step; v <= max + 1e-9; v += step) out.push(Math.round(v * 1e6) / 1e6);
  return out;
}

let tip;
function tooltip() {
  if (!tip) {
    tip = document.createElement('div');
    tip.className = 'chart-tip';
    tip.setAttribute('role', 'presentation');
    document.body.append(tip);
  }
  return tip;
}
export const hideTip = () => tip && (tip.style.opacity = '0');

/**
 * Multi-series line chart with optional uncertainty bands, a 'today' divider and a crosshair tooltip.
 * series: [{id,label,color,points:[{x,y}], step?, dashed?, width?, hidden?, forecast?}]
 * bands:  [{color, points:[{x,lo,hi}]}]
 */
export function lineChart(el, opts) {
  let o = opts;
  const ro = new ResizeObserver(() => draw());
  ro.observe(el);

  function draw() {
    const W = Math.max(280, el.clientWidth);
    const H = o.height ?? 320;
    const m = { l: o.yWidth ?? 56, r: 16, t: 14, b: 28 };
    const vis = o.series.filter((s) => !s.hidden);
    const all = vis.flatMap((s) => s.points.map((p) => ({ x: ts(p.x), y: p.y })));
    const bandPts = (o.bands ?? []).flatMap((b) => b.points.flatMap((p) => [{ x: ts(p.x), y: p.lo }, { x: ts(p.x), y: p.hi }]));
    const pts = [...all, ...bandPts].filter((p) => Number.isFinite(p.y));
    if (!pts.length) {
      el.innerHTML = '<p class="empty">No data in this range.</p>';
      return;
    }
    const x0 = Math.min(...pts.map((p) => p.x));
    const x1 = Math.max(...pts.map((p) => p.x));
    let y0 = Math.min(...pts.map((p) => p.y));
    let y1 = Math.max(...pts.map((p) => p.y));
    const pad = (y1 - y0 || y1 * 0.1 || 1) * 0.08;
    y0 = o.yMin ?? y0 - pad;
    y1 += pad;
    const sx = (x) => m.l + ((x - x0) / (x1 - x0 || 1)) * (W - m.l - m.r);
    const sy = (y) => H - m.b - ((y - y0) / (y1 - y0 || 1)) * (H - m.t - m.b);
    const fy = o.yFormat ?? ((v) => v.toFixed(0));

    const grid = niceTicks(y0, y1, 5).map((v) => `<line class="grid" x1="${m.l}" x2="${W - m.r}" y1="${sy(v)}" y2="${sy(v)}"/><text class="tick" x="${m.l - 8}" y="${sy(v) + 4}" text-anchor="end">${esc(fy(v))}</text>`).join('');
    const nx = Math.max(2, Math.floor((W - m.l) / 110));
    const xt = Array.from({ length: nx + 1 }, (_, i) => x0 + ((x1 - x0) * i) / nx).map((x, i) => `<text class="tick" x="${sx(x)}" y="${H - 8}" text-anchor="${i === 0 ? 'start' : i === nx ? 'end' : 'middle'}">${new Date(x).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })}</text>`).join('');

    const area = (o.bands ?? []).map((b) => {
      const up = b.points.map((p) => `${sx(ts(p.x)).toFixed(1)},${sy(p.hi).toFixed(1)}`);
      const dn = b.points.map((p) => `${sx(ts(p.x)).toFixed(1)},${sy(p.lo).toFixed(1)}`).reverse();
      return `<polygon points="${[...up, ...dn].join(' ')}" fill="${b.color}" opacity=".16"/>`;
    }).join('');

    const path = (s) => {
      if (!s.points.length) return '';
      let d = '';
      s.points.forEach((p, i) => {
        const X = sx(ts(p.x)).toFixed(1);
        const Y = sy(p.y).toFixed(1);
        if (i === 0) d += `M${X},${Y}`;
        else d += s.step ? `H${X}V${Y}` : `L${X},${Y}`;
      });
      return `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="${s.width ?? 1.6}" ${s.dashed ? 'stroke-dasharray="6 5"' : ''} stroke-linejoin="round" opacity="${s.opacity ?? 1}"/>`;
    };
    const today = o.today ? `<line class="today" x1="${sx(ts(o.today))}" x2="${sx(ts(o.today))}" y1="${m.t}" y2="${H - m.b}"/><text class="tick today-l" x="${sx(ts(o.today)) + 5}" y="${m.t + 10}">Forecast</text><text class="tick today-l" x="${sx(ts(o.today)) - 5}" y="${m.t + 10}" text-anchor="end">Observed</text>` : '';
    const marks = (o.markers ?? []).map((k) => `<circle cx="${sx(ts(k.x))}" cy="${sy(k.y)}" r="4.5" fill="${k.color}" stroke="#081012" stroke-width="2"><title>${esc(k.label)}</title></circle>`).join('');

    el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${esc(o.label ?? 'Line chart')}">
      ${grid}${xt}${area}${today}${vis.map(path).join('')}${marks}
      <line class="cross" y1="${m.t}" y2="${H - m.b}" style="display:none"/><g class="dots"></g>
      <rect class="hit" x="${m.l}" y="${m.t}" width="${W - m.l - m.r}" height="${H - m.t - m.b}" fill="transparent"/></svg>`;

    const svg = el.firstElementChild;
    const cross = svg.querySelector('.cross');
    const dots = svg.querySelector('.dots');
    const valueAt = (s, x) => {
      let lo = 0;
      let hi = s.points.length - 1;
      if (hi < 0 || ts(s.points[0].x) > x) return null;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (ts(s.points[mid].x) <= x) lo = mid;
        else hi = mid - 1;
      }
      return Math.abs(ts(s.points[lo].x) - x) > 3 * DAY && !s.step ? null : s.points[lo];
    };
    const move = (ev) => {
      const r = svg.getBoundingClientRect();
      const px = ((ev.clientX - r.left) / r.width) * W;
      const x = Math.round((x0 + ((px - m.l) / (W - m.l - m.r)) * (x1 - x0)) / DAY) * DAY;
      const cx = sx(x);
      if (cx < m.l || cx > W - m.r) return;
      cross.setAttribute('x1', cx);
      cross.setAttribute('x2', cx);
      cross.style.display = '';
      const rows = [];
      let dd = '';
      for (const s of vis) {
        const p = valueAt(s, x);
        if (!p) continue;
        rows.push(`<div><i style="background:${s.color}"></i><span>${esc(s.label)}</span><b>${esc(fy(p.y))}</b></div>`);
        dd += `<circle cx="${cx}" cy="${sy(p.y)}" r="3.5" fill="${s.color}" stroke="#081012" stroke-width="1.5"/>`;
      }
      const band = (o.bands ?? []).map((b) => b.points.find((p) => ts(p.x) === x)).find(Boolean);
      if (band) rows.push(`<div class="muted"><span>80% range</span><b>${esc(fy(band.lo))} - ${esc(fy(band.hi))}</b></div>`);
      dots.innerHTML = dd;
      const t = tooltip();
      t.innerHTML = `<div class="tt-d">${new Date(x).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })}${o.today && x > ts(o.today) ? ' <em>forecast</em>' : ''}</div>${rows.join('')}`;
      t.style.opacity = '1';
      const tw = t.offsetWidth;
      t.style.left = `${Math.min(window.innerWidth - tw - 8, ev.clientX + 16)}px`;
      t.style.top = `${ev.clientY + window.scrollY + 14}px`;
    };
    const leave = () => {
      cross.style.display = 'none';
      dots.innerHTML = '';
      hideTip();
    };
    svg.querySelector('.hit').addEventListener('pointermove', move);
    svg.querySelector('.hit').addEventListener('pointerleave', leave);
  }
  draw();
  return {
    update(next) {
      o = { ...o, ...next };
      draw();
    },
    destroy() {
      ro.disconnect();
      hideTip();
    },
  };
}

/** Inline sparkline string. values may contain nulls (gaps). */
export function sparkline(values, { w = 96, h = 28, color = 'var(--cyan)', fill = true } = {}) {
  const v = values.filter((x) => x != null);
  if (v.length < 2) return '<svg class="spark" width="96" height="28"></svg>';
  const min = Math.min(...v);
  const max = Math.max(...v);
  const pts = values.map((x, i) => (x == null ? null : [((i / (values.length - 1)) * (w - 2) + 1).toFixed(1), (h - 3 - ((x - min) / (max - min || 1)) * (h - 6)).toFixed(1)])).filter(Boolean);
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${p[0]},${p[1]}`).join('');
  const last = pts.at(-1);
  return `<svg class="spark" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" aria-hidden="true">${fill ? `<path d="${d}L${last[0]},${h}L${pts[0][0]},${h}Z" fill="${color}" opacity=".12"/>` : ''}<path d="${d}" fill="none" stroke="${color}" stroke-width="1.5" stroke-linejoin="round"/><circle cx="${last[0]}" cy="${last[1]}" r="2" fill="${color}"/></svg>`;
}

/** Polar chart: one polygon per series across named axes. values null are drawn at the centre. */
export function polarChart(el, { axes, series, max, size = 300, fmt = (v) => v }) {
  const c = size / 2;
  const R = size / 2 - 44;
  const top = max ?? Math.max(1, ...series.flatMap((s) => s.values.filter((v) => v != null)));
  const ang = (i) => -Math.PI / 2 + (i / axes.length) * Math.PI * 2;
  const pt = (i, v) => [c + Math.cos(ang(i)) * R * (v / top), c + Math.sin(ang(i)) * R * (v / top)];
  const rings = [0.25, 0.5, 0.75, 1].map((f) => `<polygon points="${axes.map((_, i) => pt(i, top * f).map((n) => n.toFixed(1)).join(',')).join(' ')}" class="ring"/>`).join('');
  const spokes = axes.map((a, i) => { const [x, y] = pt(i, top); const [lx, ly] = pt(i, top * 1.2); return `<line x1="${c}" y1="${c}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" class="ring"/><text class="tick" x="${lx.toFixed(1)}" y="${(ly + 3).toFixed(1)}" text-anchor="${Math.abs(lx - c) < 6 ? 'middle' : lx > c ? 'start' : 'end'}">${esc(a)}</text>`; }).join('');
  const polys = series.map((s) => {
    const p = s.values.map((v, i) => pt(i, Math.min(top, v ?? 0)).map((n) => n.toFixed(1)).join(',')).join(' ');
    const dots = s.values.map((v, i) => v == null ? '' : `<circle cx="${pt(i, Math.min(top, v))[0].toFixed(1)}" cy="${pt(i, Math.min(top, v))[1].toFixed(1)}" r="3" fill="${s.color}"><title>${esc(s.label)} - ${esc(axes[i])}: ${esc(fmt(v))}</title></circle>`).join('');
    return `<polygon points="${p}" fill="${s.color}" fill-opacity=".1" stroke="${s.color}" stroke-width="1.8"/>${dots}`;
  }).join('');
  el.innerHTML = `<svg viewBox="0 0 ${size} ${size}" width="100%" style="max-width:${size + 60}px" role="img" aria-label="Store price premium by category">${rings}${spokes}${polys}</svg>`;
}
