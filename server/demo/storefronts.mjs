// Three fictional storefronts with deliberately different markup:
//   lumen    - HTML with schema.org JSON-LD
//   gridline - HTML with microdata and data-* attributes
//   voltpost - JSON catalogue API plus HTML pages using Open Graph meta tags
import { CATALOG, TITLES } from './catalog.mjs';
import { STORES, carries, skuFor, marketState, fnvHash } from './simulate.mjs';

const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const money = (n) => n.toFixed(2);

const PAGE_SIZE = { lumen: 12, gridline: 10, voltpost: 15 };

function stockOf(slug) {
  return CATALOG.filter((p) => carries(slug, p));
}
const bySku = (slug, sku) => stockOf(slug).find((p) => skuFor(slug, p) === sku);

const THEME = {
  lumen: { bg: '#faf6ef', ink: '#2a2118', accent: '#c4552d', font: 'Georgia, serif' },
  gridline: { bg: '#f1f3f5', ink: '#111827', accent: '#0f766e', font: 'system-ui, sans-serif' },
  voltpost: { bg: '#0f1226', ink: '#e8eaff', accent: '#7c83ff', font: 'system-ui, sans-serif' },
};

function layout(slug, title, body, head = '') {
  const t = THEME[slug];
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>${head}
<style>body{margin:0;background:${t.bg};color:${t.ink};font:16px/1.5 ${t.font}}a{color:${t.accent}}header{padding:18px 28px;border-bottom:1px solid ${t.accent}55;display:flex;gap:16px;align-items:baseline}
header b{font-size:22px;color:${t.accent}}main{max-width:1000px;margin:0 auto;padding:24px}.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:16px;padding:0;list-style:none}
.card{display:block;border:1px solid ${t.accent}44;border-radius:8px;padding:12px;text-decoration:none;color:inherit}.card img{width:100%;height:120px;object-fit:contain}
.price{font-weight:700;font-size:22px}.was{opacity:.6;text-decoration:line-through;margin-left:8px}.out{color:#b42318}.in{color:#1a7f37}.pager{margin:24px 0}</style></head>
<body><header><b>${esc(STORES[slug].name)}</b><span>Demonstration storefront - fictional products</span><a href="/demo/">All stores</a></header><main>${body}</main></body></html>`;
}

function snapshot(slug, p, day) {
  const m = marketState(slug, p, day);
  return { ...m, sku: skuFor(slug, p), title: TITLES[slug](p), image: `/demo/img/${p.id}.svg` };
}

// ---- lumen ----
function lumenListing(page, day) {
  const items = stockOf('lumen');
  const slice = items.slice((page - 1) * PAGE_SIZE.lumen, page * PAGE_SIZE.lumen);
  const cards = slice
    .map((p) => {
      const s = snapshot('lumen', p, day);
      return `<li><a class="card" href="/demo/lumen/p/${s.sku}"><img src="${s.image}" alt=""><div>${esc(s.title)}</div><div class="price">$${money(s.price)}</div></a></li>`;
    })
    .join('');
  const more = page * PAGE_SIZE.lumen < items.length ? `<a rel="next" href="/demo/lumen/products?page=${page + 1}">Next page</a>` : '';
  return layout('lumen', 'Shop all - Lumen & Co', `<h1>All products</h1><ul class="grid">${cards}</ul><div class="pager">${more}</div>`);
}

function lumenProduct(p, day) {
  const s = snapshot('lumen', p, day);
  const ld = {
    '@context': 'https://schema.org',
    '@type': 'Product',
    sku: s.sku,
    gtin13: p.gtin,
    mpn: p.model,
    name: s.title,
    brand: { '@type': 'Brand', name: p.brand },
    category: p.category,
    image: s.image,
    offers: {
      '@type': 'Offer',
      price: money(s.price),
      priceCurrency: 'USD',
      availability: s.available ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock',
      ...(s.listPrice > s.price ? { priceSpecification: { '@type': 'UnitPriceSpecification', priceType: 'https://schema.org/ListPrice', price: money(s.listPrice), priceCurrency: 'USD' } } : {}),
    },
  };
  const body = `<h1>${esc(s.title)}</h1><img src="${s.image}" alt="" width="240"><p class="price">$${money(s.price)}${s.listPrice > s.price ? `<span class="was">$${money(s.listPrice)}</span>` : ''}</p>
<p class="${s.available ? 'in' : 'out'}">${s.available ? 'In stock' : 'Sold out'}</p><p>SKU ${esc(s.sku)}</p>`;
  return layout('lumen', s.title, body, `<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, '\\u003c')}</script>`);
}

// ---- gridline ----
function gridlineListing(page, day) {
  const items = stockOf('gridline');
  const slice = items.slice((page - 1) * PAGE_SIZE.gridline, page * PAGE_SIZE.gridline);
  const rows = slice
    .map((p) => {
      const s = snapshot('gridline', p, day);
      return `<li><a class="card" href="/demo/gridline/item/${s.sku}" data-sku="${s.sku}"><img src="${s.image}" alt=""><div>${esc(s.title)}</div><div class="price">$${money(s.price)}</div></a></li>`;
    })
    .join('');
  const more = page * PAGE_SIZE.gridline < items.length ? `<a rel="next" href="/demo/gridline/shop?page=${page + 1}">More products</a>` : '';
  return layout('gridline', 'Shop - Gridline Outlet', `<h1>Outlet</h1><ul class="grid">${rows}</ul><div class="pager">${more}</div>`);
}

function gridlineProduct(p, day) {
  const s = snapshot('gridline', p, day);
  // Some listings omit the model and EAN, which forces title based matching.
  const sparse = fnvHash(`sparse/${p.id}`) % 100 < 22;
  const attrs = [
    `data-sku="${s.sku}"`,
    `data-brand="${esc(p.brand.toUpperCase())}"`,
    sparse ? '' : `data-model="${esc(p.model)}"`,
    sparse ? '' : `data-ean="${p.gtin}"`,
    `data-category="${esc(p.category)}"`,
    `data-price="${money(s.price)}"`,
    s.listPrice > s.price ? `data-was="${money(s.listPrice)}"` : '',
    `data-currency="USD"`,
    `data-stock="${s.available ? 'in' : 'out'}"`,
  ]
    .filter(Boolean)
    .join(' ');
  const body = `<article class="product" itemscope itemtype="https://schema.org/Product" ${attrs}>
<h1 itemprop="name">${esc(s.title)}</h1><img src="${s.image}" alt="" width="240" itemprop="image">
<p class="price">$<span itemprop="price" content="${money(s.price)}">${money(s.price)}</span>${s.listPrice > s.price ? `<span class="was">$${money(s.listPrice)}</span>` : ''}</p>
<p class="${s.available ? 'in' : 'out'}">${s.available ? 'In stock' : 'Out of stock'}</p></article>`;
  return layout('gridline', s.title, body);
}

// ---- voltpost ----
function voltpostItem(p, day) {
  const s = snapshot('voltpost', p, day);
  const spec = [p.size, p.extra, ...p.units].filter(Boolean);
  return {
    id: s.sku,
    name: s.title,
    brand: p.brand,
    model: p.model,
    ean: fnvHash(`vp-ean/${p.id}`) % 100 < 50 ? p.gtin : null,
    category: p.category,
    colour: p.color,
    spec,
    image: s.image,
    url: `/demo/voltpost/product/${s.sku}`,
    price: { amount: money(s.price), list_amount: s.listPrice > s.price ? money(s.listPrice) : null, currency: 'USD' },
    availability: s.available ? 'IN_STOCK' : 'SOLD_OUT',
  };
}

function voltpostPage(p, day) {
  const it = voltpostItem(p, day);
  const meta = `<meta property="og:type" content="product"><meta property="og:title" content="${esc(it.name)}"><meta property="og:image" content="${it.image}">
<meta property="product:price:amount" content="${it.price.amount}"><meta property="product:price:currency" content="USD"><meta property="product:availability" content="${it.availability === 'IN_STOCK' ? 'in stock' : 'out of stock'}">
<meta property="product:brand" content="${esc(it.brand)}">`;
  const body = `<h1>${esc(it.name)}</h1><img src="${it.image}" alt="" width="240"><p class="price">$${it.price.amount}</p><p>Colour: ${esc(it.colour)}</p><p class="${it.availability === 'IN_STOCK' ? 'in' : 'out'}">${it.availability === 'IN_STOCK' ? 'In stock' : 'Sold out'}</p>`;
  return layout('voltpost', it.name, body, meta);
}

// ---- shared ----
const ROBOTS = {
  lumen: 'User-agent: *\nDisallow: /demo/lumen/cart\nDisallow: /demo/lumen/account\n',
  gridline: 'User-agent: *\nCrawl-delay: 0.1\nDisallow: /demo/gridline/cart\n\nUser-agent: BadBot\nDisallow: /\n',
  voltpost: 'User-agent: *\nDisallow: /demo/voltpost/checkout\n',
};

const COLORS = { Laptops: '#4cc9f0', Phones: '#f15bb5', Audio: '#ffb703', Monitors: '#9dff6a', 'Smart Home': '#b69cff' };
function imageSvg(id) {
  const p = CATALOG.find((c) => c.id === id);
  if (!p) return null;
  const c = COLORS[p.category];
  const shape =
    p.category === 'Phones' ? '<rect x="70" y="14" width="60" height="112" rx="10"/>'
    : p.category === 'Audio' ? '<path d="M50 90v-20a50 50 0 0 1 100 0v20" fill="none" stroke="currentColor" stroke-width="10"/><rect x="42" y="82" width="22" height="36" rx="8"/><rect x="136" y="82" width="22" height="36" rx="8"/>'
    : p.category === 'Monitors' ? '<rect x="30" y="20" width="140" height="80" rx="6"/><rect x="92" y="100" width="16" height="22"/><rect x="66" y="122" width="68" height="6"/>'
    : p.category === 'Smart Home' ? '<circle cx="100" cy="70" r="40"/><circle cx="100" cy="70" r="14" fill="#0b1214"/>'
    : '<rect x="36" y="26" width="128" height="80" rx="6"/><path d="M20 112h160l-10 14H30z"/>';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 140" color="${c}" fill="${c}"><rect width="200" height="140" fill="#0b1214"/><g opacity=".9">${shape}</g></svg>`;
}

const html = (body, status = 200) => ({ status, type: 'text/html; charset=utf-8', body });
const json = (obj, status = 200) => ({ status, type: 'application/json; charset=utf-8', body: JSON.stringify(obj) });
const notFound = () => html(layout('lumen', 'Not found', '<h1>Not found</h1>'), 404);

/**
 * Pure request handler for /demo/*. dayIndex is days since the simulation origin.
 * counter/failureRate inject deterministic 503s to exercise collector retries.
 */
export function renderDemo({ path, query = {}, dayIndex, failureRate = 0, counter = 0 }) {
  if (path === '/demo' || path === '/demo/') {
    const links = Object.values(STORES).map((s) => `<li><a href="/demo/${s.slug}/${s.slug === 'lumen' ? 'products' : s.slug === 'gridline' ? 'shop' : 'api/products'}">${esc(s.name)}</a></li>`).join('');
    return html(layout('lumen', 'PriceRadar demo stores', `<h1>Demo storefronts</h1><p>Fictional stores used by PriceRadar collectors.</p><ul>${links}</ul>`));
  }
  const img = /^\/demo\/img\/(\d+)\.svg$/.exec(path);
  if (img) {
    const svg = imageSvg(Number(img[1]));
    return svg ? { status: 200, type: 'image/svg+xml', body: svg } : notFound();
  }
  const m = /^\/demo\/(lumen|gridline|voltpost)(\/.*)?$/.exec(path);
  if (!m) return notFound();
  const [, slug, rest = '/'] = m;
  if (rest === '/robots.txt') return { status: 200, type: 'text/plain; charset=utf-8', body: ROBOTS[slug] };

  if (failureRate > 0 && fnvHash(`fail/${counter}`) % 1000 < failureRate * 1000) {
    return { status: 503, type: 'text/plain', body: 'Service unavailable', headers: { 'retry-after': '1' } };
  }
  const page = Math.max(1, Number.parseInt(query.page ?? '1', 10) || 1);

  if (slug === 'lumen') {
    if (rest === '/products') return html(lumenListing(page, dayIndex));
    const pm = /^\/p\/([\w-]+)$/.exec(rest);
    const p = pm && bySku('lumen', pm[1]);
    return p ? html(lumenProduct(p, dayIndex)) : notFound();
  }
  if (slug === 'gridline') {
    if (rest === '/shop') return html(gridlineListing(page, dayIndex));
    const pm = /^\/item\/(\w+)$/.exec(rest);
    const p = pm && bySku('gridline', pm[1]);
    return p ? html(gridlineProduct(p, dayIndex)) : notFound();
  }
  if (rest === '/api/products') {
    const items = stockOf('voltpost');
    const cursor = Math.max(0, Number.parseInt(query.cursor ?? '0', 10) || 0);
    const slice = items.slice(cursor, cursor + PAGE_SIZE.voltpost);
    const next = cursor + PAGE_SIZE.voltpost < items.length ? String(cursor + PAGE_SIZE.voltpost) : null;
    return json({ items: slice.map((p) => ({ id: skuFor('voltpost', p), url: `/demo/voltpost/api/products/${skuFor('voltpost', p)}` })), next_cursor: next });
  }
  const am = /^\/api\/products\/(\w+)$/.exec(rest);
  if (am) {
    const p = bySku('voltpost', am[1]);
    return p ? json(voltpostItem(p, dayIndex)) : json({ error: 'not_found' }, 404);
  }
  const pm = /^\/product\/(\w+)$/.exec(rest);
  const p = pm && bySku('voltpost', pm[1]);
  return p ? html(voltpostPage(p, dayIndex)) : notFound();
}
