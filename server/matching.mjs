// Product matching. The rule of thumb: never merge on a hunch. A listing joins an
// existing product automatically only on a GTIN match or an exact brand+model
// match with compatible attributes. Title similarity only proposes a match for review.

const COLORS = new Set(['black', 'white', 'silver', 'graphite', 'sand', 'midnight', 'titanium', 'coral', 'slate', 'ivory', 'olive', 'blue', 'green', 'red', 'gold', 'grey', 'gray']);
const VARIANTS = new Set(['pro', 'max', 'plus', 'mini', 'lite', 'ultra', 'se', 'xl', 'air', 'fold']);
const RESOLUTIONS = new Set(['hd', 'fhd', 'qhd', 'uhd', 'wqhd', 'uwqhd', '4k', '8k']);
const ACCESSORY = new Set(['charger', 'case', 'cover', 'strap', 'adapter', 'cable', 'stand', 'protector', 'dock', 'sleeve']);
const GENERIC = new Set(['laptop', 'notebook', 'smartphone', 'phone', 'headphones', 'wireless', 'earbuds', 'monitor', 'display', 'smart', 'home', 'ssd', 'ram', 'with', 'and', 'the', 'for', 'of', 'hub', 'speaker', 'portable', 'camera', 'security', 'thermostat', 'doorbell', 'video', 'soundbar', 'anc', 'bulb', 'pack', 'inch', 'in', 'new']);

export const normalizeText = (s) => String(s ?? '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
export const modelKey = (s) => normalizeText(s).replace(/[^a-z0-9]/g, '');

/** Valid GTIN-8/12/13/14 (check digit verified), normalised to 14 digits; otherwise null. */
export function cleanGtin(v) {
  const d = String(v ?? '').replace(/\D/g, '');
  if (![8, 12, 13, 14].includes(d.length)) return null;
  let sum = 0;
  for (let i = d.length - 2, w = 3; i >= 0; i--, w = w === 3 ? 1 : 3) sum += Number(d[i]) * w;
  return (10 - (sum % 10)) % 10 === Number(d.at(-1)) ? d.padStart(14, '0') : null;
}

const SPEC = /(\d+(?:\.\d+)?)\s*(gb|tb|hz|mah|inch|in)\b/g;
const clean = (v) => normalizeText(v).replace(/(\d)\s*"/g, '$1 inch ').replace(/[-/(),]/g, ' ');
const words = (v) => v.split(/[^a-z0-9.]+/).filter(Boolean);

/** Extracts comparable attributes from a listing. */
export function fingerprint({ title, brand, model, attrs = {} }) {
  const titleText = clean(title);
  const specText = `${titleText} ${clean((attrs.spec ?? []).join(' '))}`;
  const specs = new Set();
  for (const m of specText.matchAll(SPEC)) specs.add(`${m[1]}${m[2] === 'in' ? 'inch' : m[2]}`);
  for (const t of words(specText)) if (RESOLUTIONS.has(t)) specs.add(t);
  // Identity tokens come from the title with its specs removed, so "Slate 13" keeps its 13 while "13-inch" does not.
  const tokens = words(titleText.replace(SPEC, ' '));
  // Titles put the colour last; a colour word elsewhere ("Slate 13") is part of the name.
  const last = words(titleText).at(-1);
  const color = normalizeText(attrs.color) || (COLORS.has(last) ? last : null);
  const colorAt = color ? tokens.lastIndexOf(color) : -1;
  const core = new Set(tokens.filter((t, i) => i !== colorAt && !GENERIC.has(t) && !RESOLUTIONS.has(t) && !ACCESSORY.has(t)));
  return {
    brand: normalizeText(brand),
    model: model ? modelKey(model) : null,
    specs,
    color,
    variants: new Set(tokens.filter((t) => VARIANTS.has(t))),
    accessories: new Set(tokens.filter((t) => ACCESSORY.has(t))),
    core,
  };
}

const subset = (a, b) => [...a].every((x) => b.has(x));
const same = (a, b) => a.size === b.size && subset(a, b);

/** Why two fingerprints cannot be the same product, or null when they are compatible. */
export function conflict(a, b) {
  if (a.brand && b.brand && a.brand !== b.brand) return 'brand differs';
  if (!same(a.variants, b.variants)) return 'variant differs';
  if (!same(a.accessories, b.accessories)) return 'accessory vs device';
  if (a.specs.size && b.specs.size && !subset(a.specs, b.specs) && !subset(b.specs, a.specs)) return 'specifications differ';
  if (a.color && b.color && a.color !== b.color) return 'colour differs';
  return null;
}

export function similarity(a, b) {
  const inter = [...a.core].filter((t) => b.core.has(t)).length;
  const union = new Set([...a.core, ...b.core]).size;
  return union ? inter / union : 0;
}

const FUZZY_REVIEW_THRESHOLD = 0.8;

/**
 * Decides how a raw listing maps onto existing products.
 * candidates: [{id, gtin, brand, model, name, attributes:{fp?}, storeIds:Set}] built from confirmed sources.
 * Returns {productId|null, status, method, confidence, note}.
 */
export function matchListing(raw, candidates, storeId) {
  const gtin = cleanGtin(raw.gtin);
  const fp = fingerprint(raw);
  const sameStoreHasOther = (c, sku) => c.sources.some((s) => s.storeId === storeId && s.sku !== sku);

  // A GTIN is authoritative for identity (titles may omit storage tier or colour);
  // only a brand clash or a duplicate listing in the same store needs a human.
  if (gtin) {
    const hit = candidates.find((c) => c.gtin === gtin);
    if (hit) {
      if (fp.brand && normalizeText(hit.brand) !== fp.brand) return { productId: hit.id, status: 'review', method: 'gtin', confidence: 0.6, note: 'GTIN matches but brand differs' };
      if (sameStoreHasOther(hit, raw.sku)) return { productId: hit.id, status: 'review', method: 'gtin', confidence: 0.7, note: 'store already lists this product under another SKU' };
      return { productId: hit.id, status: 'confirmed', method: 'gtin', confidence: 1, note: null };
    }
  }

  const pool = candidates.filter((c) => normalizeText(c.brand) === fp.brand);
  if (fp.model) {
    for (const c of pool) {
      if (modelKey(c.model) !== fp.model) continue;
      const cfp = fingerprint({ title: c.name, brand: c.brand, model: c.model, attrs: c.attrs });
      if (conflict(fp, cfp)) continue;
      // Model alone is ambiguous across storage tiers or colours; require both sides to state them, or agree.
      const ambiguous = (!fp.specs.size && cfp.specs.size) || (!fp.color && cfp.color) || (fp.specs.size && !cfp.specs.size);
      if (ambiguous) continue;
      if (gtin && c.gtin && gtin !== c.gtin) continue;
      if (sameStoreHasOther(c, raw.sku)) return { productId: c.id, status: 'review', method: 'model', confidence: 0.7, note: 'store already lists this product under another SKU' };
      return { productId: c.id, status: 'confirmed', method: 'model', confidence: 0.95, note: null };
    }
  }

  let best = null;
  for (const c of pool) {
    const cfp = fingerprint({ title: c.name, brand: c.brand, model: c.model, attrs: c.attrs });
    if (conflict(fp, cfp)) continue;
    if (gtin && c.gtin && gtin !== c.gtin) continue;
    const score = similarity(fp, cfp);
    if (score >= FUZZY_REVIEW_THRESHOLD && (!best || score > best.score)) best = { c, score };
  }
  if (best) return { productId: best.c.id, status: 'review', method: 'fuzzy', confidence: Math.round(best.score * 100) / 100, note: 'title similarity only' };

  return { productId: null, status: 'confirmed', method: 'new', confidence: 1, note: null };
}
