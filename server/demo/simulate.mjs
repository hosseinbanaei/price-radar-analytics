// Deterministic market simulation behind the demonstration storefronts.
// A price depends only on (store, product, day index), so history can be
// replayed identically for seeding and storefront rendering.

export function fnvHash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
  return h >>> 0;
}

function mulberry32(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const STORES = {
  lumen: { slug: 'lumen', name: 'Lumen & Co', adapter: 'lumen', factor: 1.0, coverage: 90, style: 'x.99' },
  gridline: { slug: 'gridline', name: 'Gridline Outlet', adapter: 'gridline', factor: 0.965, coverage: 80, style: 'x5' },
  voltpost: { slug: 'voltpost', name: 'Voltpost', adapter: 'voltpost', factor: 1.03, coverage: 75, style: 'cents' },
};

export const carries = (storeSlug, product) => fnvHash(`${storeSlug}/${product.id}`) % 100 < STORES[storeSlug].coverage;

export const skuFor = (storeSlug, p) =>
  storeSlug === 'lumen'
    ? `LM-${String(p.id).padStart(4, '0')}`
    : storeSlug === 'gridline'
      ? `GL${100000 + p.id * 7}`
      : `vp_${(p.id * 7919).toString(36)}`;

/** Days after the simulation origin when the market-wide winter sale runs. */
const SALE_START = 96;
const SALE_LENGTH = 4;

const cache = new Map();

function round(style, v) {
  if (style === 'x.99') return Math.max(1, Math.round(v) - 0.01);
  if (style === 'x5') return Math.max(5, Math.round(v / 5) * 5);
  return Math.round(v * 100) / 100;
}

function init(storeSlug, p) {
  const rng = mulberry32(fnvHash(`${storeSlug}#${p.id}`));
  return {
    rng,
    level: p.base * STORES[storeSlug].factor * (0.97 + rng() * 0.06),
    promoLeft: 0,
    promoDepth: 0,
    nextPromo: 8 + Math.floor(rng() * 30),
    stockLeft: 0,
    price: [],
    list: [],
    avail: [],
  };
}

function step(st, storeSlug, p, day) {
  const { rng } = st;
  if (rng() < 0.1) st.level *= 1 + (rng() - 0.58) * 0.06;
  st.level *= 1 + p.drift;
  if (p.launchDrop && day === SALE_START + 30) st.level *= 1 - p.launchDrop;
  st.level = Math.max(st.level, p.base * 0.55);

  if (st.promoLeft > 0) st.promoLeft -= 1;
  else if (st.nextPromo <= 0) {
    st.promoLeft = 3 + Math.floor(rng() * 4);
    st.promoDepth = 0.05 + rng() * 0.11;
    st.nextPromo = 25 + Math.floor(rng() * 25);
  } else st.nextPromo -= 1;

  let discount = st.promoLeft > 0 ? st.promoDepth : 0;
  if (day >= SALE_START && day < SALE_START + SALE_LENGTH) discount = Math.max(discount, 0.1 + (fnvHash(storeSlug) % 5) / 100);

  if (st.stockLeft > 0) st.stockLeft -= 1;
  else if (rng() < 0.012) st.stockLeft = 2 + Math.floor(rng() * 8);

  const style = STORES[storeSlug].style;
  st.price.push(round(style, st.level * (1 - discount)));
  st.list.push(round(style, st.level));
  st.avail.push(st.stockLeft > 0 ? 0 : 1);
}

/** Price state of a product in a store on a given day index (days since origin). */
export function marketState(storeSlug, product, day) {
  const key = `${storeSlug}/${product.id}`;
  let st = cache.get(key);
  if (!st) cache.set(key, (st = init(storeSlug, product)));
  const target = Math.max(0, day);
  while (st.price.length <= target) step(st, storeSlug, product, st.price.length);
  return { price: st.price[target], listPrice: st.list[target], available: st.avail[target] === 1 };
}
