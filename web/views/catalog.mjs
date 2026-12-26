import { $, $$, html, money, pct, raw, tone } from '../ui.mjs';
import { sparkline } from '../charts.mjs';
import { CAT_COLORS } from './overview.mjs';

export const productCard = (p) => html`<a class="pcard" href="#/product/${p.id}">
  <img src="${p.image ?? ''}" alt="" loading="lazy" width="200" height="108">
  <div class="nm">${p.name}</div>
  <div class="pr"><b>${p.price == null ? 'n/a' : money(p.price)}</b><span class="delta ${tone(p.change30)}" title="Change over 30 days">${pct(p.change30)}</span></div>
  <div class="meta"><span>${p.inStock ? `${p.storesInStock}/${p.stores} stores in stock` : 'Out of stock'}</span>${raw(sparkline(p.sparkline, { color: p.change30 > 0 ? 'var(--bad)' : 'var(--good)', w: 80 }))}</div>
  ${p.atLow ? raw('<span class="chip good" style="position:absolute;top:18px;left:18px">record low</span>') : ''}
</a>`;

export default async function (rootEl, { api, go }, route) {
  const q = route.query;
  const [{ products }, { categories }, { stores }] = await Promise.all([
    api('/products', { query: { q: q.q, category: q.cat, store: q.store, sort: q.sort, inStock: q.stock } }),
    api('/categories'),
    api('/stores'),
  ]);
  const setQ = (patch) => {
    const n = { ...q, ...patch };
    const s = new URLSearchParams(Object.entries(n).filter(([, v]) => v));
    go(`#/catalog${s.toString() ? `?${s}` : ''}`);
  };
  rootEl.innerHTML = html`<div class="toolbar">
      <div class="grow"><label class="sr" for="q">Search products</label><input id="q" type="search" placeholder="Search by name, brand or model" value="${q.q ?? ''}"></div>
      <label class="sr" for="store">Store</label><select id="store" style="width:auto"><option value="">All stores</option>${stores.filter((s) => s.enabled).map((s) => html`<option value="${s.slug}" ${q.store === s.slug ? 'selected' : ''}>${s.name}</option>`)}</select>
      <label class="sr" for="sort">Sort</label><select id="sort" style="width:auto">${[['name', 'Name'], ['price_asc', 'Price: low to high'], ['price_desc', 'Price: high to low'], ['drop', 'Biggest 30d drop'], ['rise', 'Biggest 30d rise']].map(([v, l]) => html`<option value="${v}" ${(q.sort ?? 'name') === v ? 'selected' : ''}>${l}</option>`)}</select>
      <button class="pill" id="stock" aria-pressed="${q.stock === '1'}">In stock only</button>
    </div>
    <div class="toolbar"><button class="pill" data-cat="" aria-pressed="${!q.cat}">All <span class="faint">${categories.reduce((n, c) => n + c.products, 0)}</span></button>
      ${categories.map((c) => html`<button class="pill" data-cat="${c.name}" aria-pressed="${q.cat === c.name}"><i style="background:${CAT_COLORS[c.name] ?? '#9bb3ac'}"></i>${c.name} <span class="faint">${c.products}</span></button>`)}</div>
    ${products.length ? html`<div class="cards">${products.map(productCard)}</div>` : html`<p class="empty">No products match these filters.</p>`}`.s;
  let t;
  $('#q', rootEl).addEventListener('input', (e) => {
    clearTimeout(t);
    t = setTimeout(() => setQ({ q: e.target.value.trim() }), 300);
  });
  $('#store', rootEl).addEventListener('change', (e) => setQ({ store: e.target.value }));
  $('#sort', rootEl).addEventListener('change', (e) => setQ({ sort: e.target.value }));
  $('#stock', rootEl).addEventListener('click', () => setQ({ stock: q.stock === '1' ? '' : '1' }));
  $$('[data-cat]', rootEl).forEach((b) => b.addEventListener('click', () => setQ({ cat: b.dataset.cat })));
}
