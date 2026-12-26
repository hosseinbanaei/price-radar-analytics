// Source-specific extraction adapters. Each adapter turns one store's pages into
// the same raw record; everything after that (validation, matching, storage) is shared.
//
//   firstListingUrl(store)            -> URL of the first catalogue page
//   parseListing(text, url)           -> { urls: string[], next: string|null }
//   parseProduct(text, url)           -> raw record (see below), or throws
//
// raw: { sku, title, brand, model, gtin, category, price, listPrice, currency, available, image, attrs }
import { decode, firstTag, isType, jsonLd, textOf, toNumber } from '../html.mjs';

const abs = (href, base) => new URL(decode(href), base).href;
const hrefs = (text, re, base) => [...text.matchAll(re)].map((m) => abs(m[1], base));
const nextHref = (text, base) => {
  const m = /<a[^>]*rel=["']next["'][^>]*href=["']([^"']+)["']/i.exec(text);
  return m ? abs(m[1], base) : null;
};

const lumen = {
  id: 'lumen',
  firstListingUrl: (store) => `${store.base_url}/products?page=1`,
  parseListing: (text, url) => ({ urls: hrefs(text, /<a class="card" href="([^"]+)"/g, url), next: nextHref(text, url) }),
  parseProduct(text) {
    const node = jsonLd(text).find((n) => isType(n, 'Product'));
    if (!node) throw new Error('no Product JSON-LD');
    const offer = [].concat(node.offers ?? [])[0] ?? {};
    const list = offer.priceSpecification && /ListPrice/.test(offer.priceSpecification.priceType || '') ? toNumber(offer.priceSpecification.price) : null;
    return {
      sku: node.sku,
      title: node.name,
      brand: node.brand?.name ?? node.brand,
      model: node.mpn ?? null,
      gtin: node.gtin13 ?? node.gtin ?? null,
      category: node.category ?? null,
      price: toNumber(offer.price),
      listPrice: list,
      currency: offer.priceCurrency,
      available: /InStock|LimitedAvailability/.test(offer.availability || ''),
      image: node.image ?? null,
      attrs: {},
    };
  },
};

const gridline = {
  id: 'gridline',
  firstListingUrl: (store) => `${store.base_url}/shop?page=1`,
  parseListing: (text, url) => ({ urls: hrefs(text, /<a class="card" href="([^"]+)" data-sku=/g, url), next: nextHref(text, url) }),
  parseProduct(text) {
    const a = firstTag(text, /<article[^>]*class="product"[^>]*>/i);
    if (!a) throw new Error('no product element');
    return {
      sku: a['data-sku'],
      title: textOf(text, 'h1'),
      brand: a['data-brand'] ? a['data-brand'].charAt(0) + a['data-brand'].slice(1).toLowerCase() : null,
      model: a['data-model'] ?? null,
      gtin: a['data-ean'] ?? null,
      category: a['data-category'] ?? null,
      price: toNumber(a['data-price']),
      listPrice: a['data-was'] ? toNumber(a['data-was']) : null,
      currency: a['data-currency'],
      available: a['data-stock'] === 'in',
      image: firstTag(text, /<img[^>]*itemprop="image"[^>]*>/i)?.src ?? null,
      attrs: {},
    };
  },
};

const voltpost = {
  id: 'voltpost',
  firstListingUrl: (store) => `${store.base_url}/api/products?cursor=0`,
  parseListing(text, url) {
    const data = JSON.parse(text);
    const base = new URL(url);
    return {
      urls: data.items.map((i) => abs(i.url, url)),
      next: data.next_cursor != null ? `${base.origin}${base.pathname}?cursor=${encodeURIComponent(data.next_cursor)}` : null,
    };
  },
  parseProduct(text) {
    const it = JSON.parse(text);
    return {
      sku: it.id,
      title: it.name,
      brand: it.brand,
      model: it.model ?? null,
      gtin: it.ean ?? null,
      category: it.category ?? null,
      price: toNumber(it.price?.amount),
      listPrice: it.price?.list_amount ? toNumber(it.price.list_amount) : null,
      currency: it.price?.currency,
      available: it.availability === 'IN_STOCK',
      image: it.image ?? null,
      attrs: { color: it.colour ?? null, spec: it.spec ?? [] },
    };
  },
};

export const ADAPTERS = { lumen, gridline, voltpost };
