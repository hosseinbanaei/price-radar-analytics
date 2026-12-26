// Runs inside the page via chrome.scripting.executeScript({ func }). It must stay
// self-contained (no imports, no outer variables) because it is serialised.
// It only reads structured product signals; it never sends anything anywhere.
export function collectSignals() {
  const jsonLd = [];
  for (const el of document.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      const data = JSON.parse(el.textContent);
      for (const node of Array.isArray(data) ? data : [data]) {
        if (node && Array.isArray(node['@graph'])) jsonLd.push(...node['@graph']);
        else if (node) jsonLd.push(node);
      }
    } catch {
      // ignore malformed blocks
    }
  }
  const meta = {};
  for (const m of document.querySelectorAll('meta[property], meta[name]')) {
    const k = m.getAttribute('property') || m.getAttribute('name');
    if (k && m.content && !(k in meta)) meta[k] = m.content;
  }
  const micro = {};
  const scope = document.querySelector('[itemtype*="schema.org/Product"]');
  if (scope) {
    for (const el of scope.querySelectorAll('[itemprop]')) {
      const k = el.getAttribute('itemprop');
      if (!(k in micro)) micro[k] = el.getAttribute('content') || el.getAttribute('href') || el.getAttribute('src') || el.textContent.trim();
    }
  }
  return { url: location.href, title: document.title, h1: document.querySelector('h1')?.textContent.trim() ?? null, jsonLd, meta, micro };
}
