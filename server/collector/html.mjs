// Small, dependency-free helpers for pulling structured data out of HTML text.

const ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&nbsp;': ' ' };
export const decode = (s) => String(s ?? '').replace(/&(amp|lt|gt|quot|nbsp|#39);/g, (m) => ENTITIES[m]);

/** All JSON-LD objects in the page, with @graph members flattened. */
export function jsonLd(html) {
  const out = [];
  for (const m of html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const data = JSON.parse(m[1]);
      for (const node of Array.isArray(data) ? data : [data]) {
        if (Array.isArray(node?.['@graph'])) out.push(...node['@graph']);
        else if (node) out.push(node);
      }
    } catch {
      // Malformed JSON-LD is common in the wild; skip the block.
    }
  }
  return out;
}

export const isType = (node, type) => [].concat(node?.['@type'] ?? []).includes(type);

/** Content of <meta property|name=key content=...> regardless of attribute order. */
export function meta(html, key) {
  for (const m of html.matchAll(/<meta\s+([^>]*?)\/?>/gi)) {
    const a = attrs(m[1]);
    if ((a.property === key || a.name === key || a.itemprop === key) && a.content != null) return decode(a.content);
  }
  return null;
}

export function attrs(tagBody) {
  const out = {};
  for (const m of tagBody.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) out[m[1].toLowerCase()] = m[2] ?? m[3];
  return out;
}

/** Attributes of the first element whose opening tag matches the regex. */
export function firstTag(html, tagRegex) {
  const m = tagRegex.exec(html);
  return m ? attrs(m[0]) : null;
}

export const textOf = (html, tag) => {
  const m = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, 'i').exec(html);
  return m ? decode(m[1].replace(/<[^>]+>/g, '')).trim() : null;
};

export function toNumber(v) {
  if (typeof v === 'number') return v;
  if (typeof v !== 'string') return NaN;
  const n = Number(v.replace(/[^0-9.]/g, ''));
  return v.trim() === '' ? NaN : n;
}
