// Pure product extraction from page signals (see collect.js). No DOM access, so it
// is unit tested in Node. Priority: JSON-LD, then microdata, then Open Graph meta.

const num = (v) => {
  if (typeof v === 'number') return v;
  if (typeof v !== 'string') return NaN;
  const s = v.replace(/[^\d.,]/g, '');
  // "1.299,00" (EU) vs "1,299.00" (US): the last separator is the decimal one.
  const lastComma = s.lastIndexOf(',');
  const lastDot = s.lastIndexOf('.');
  const normalized = lastComma > lastDot ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  return normalized ? Number(normalized) : NaN;
};
const first = (v) => (Array.isArray(v) ? v[0] : v);
const text = (v) => {
  const x = first(v);
  return typeof x === 'string' ? x.trim() : x && typeof x === 'object' && typeof x.name === 'string' ? x.name.trim() : null;
};
const isProduct = (n) => [].concat(n?.['@type'] ?? []).includes('Product');
const inStock = (a) => (a == null ? null : !/OutOfStock|SoldOut|Discontinued|out of stock|sold_out/i.test(String(a)));

function fromJsonLd(nodes) {
  const node = nodes.find(isProduct);
  if (!node) return null;
  let offer = first(node.offers);
  if (offer?.['@type'] === 'AggregateOffer') offer = { ...offer, price: offer.lowPrice ?? offer.price };
  return {
    source: 'json-ld',
    title: text(node.name),
    price: num(offer?.price ?? offer?.priceSpecification?.price),
    currency: offer?.priceCurrency ?? offer?.priceSpecification?.priceCurrency ?? null,
    brand: text(node.brand),
    model: text(node.mpn) ?? text(node.model),
    gtin: text(node.gtin13) ?? text(node.gtin14) ?? text(node.gtin12) ?? text(node.gtin8) ?? text(node.gtin),
    sku: text(node.sku),
    image: text(node.image),
    category: text(node.category),
    available: inStock(offer?.availability),
  };
}

function fromMicrodata(m) {
  if (!m.name && !m.price) return null;
  return {
    source: 'microdata',
    title: m.name ?? null,
    price: num(m.price),
    currency: m.priceCurrency ?? null,
    brand: m.brand ?? null,
    model: m.mpn ?? m.model ?? null,
    gtin: m.gtin13 ?? m.gtin ?? null,
    sku: m.sku ?? null,
    image: m.image ?? null,
    category: null,
    available: inStock(m.availability),
  };
}

function fromMeta(meta) {
  const price = meta['product:price:amount'] ?? meta['og:price:amount'];
  if (!price) return null;
  return {
    source: 'open-graph',
    title: meta['og:title'] ?? null,
    price: num(price),
    currency: meta['product:price:currency'] ?? meta['og:price:currency'] ?? null,
    brand: meta['product:brand'] ?? null,
    model: null,
    gtin: meta['product:ean'] ?? null,
    sku: meta['product:retailer_item_id'] ?? null,
    image: meta['og:image'] ?? null,
    category: null,
    available: inStock(meta['product:availability']),
  };
}

const absUrl = (v, base) => {
  try {
    return v ? new URL(v, base).href : null;
  } catch {
    return null;
  }
};

/** Returns {found, product, source, problems}. A product needs a title and a positive price. */
export function extractProduct(signals) {
  const hit = [fromJsonLd(signals.jsonLd ?? []), fromMicrodata(signals.micro ?? {}), fromMeta(signals.meta ?? {})].find((c) => c && Number.isFinite(c.price) && c.price > 0);
  if (!hit) return { found: false, product: null, source: null, problems: ['No product with a price was found on this page.'] };
  const title = hit.title || signals.h1 || signals.title;
  const problems = [];
  if (!title) problems.push('No product name found.');
  if (!/^[A-Z]{3}$/i.test(hit.currency ?? '')) problems.push('Currency not stated on the page; USD will be assumed.');
  const { source, ...rest } = hit;
  return {
    found: Boolean(title),
    source,
    product: { ...rest, title, currency: (hit.currency ?? 'USD').toUpperCase(), image: absUrl(hit.image, signals.url), url: signals.url, available: hit.available ?? true },
    problems,
  };
}
