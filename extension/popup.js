import { collectSignals } from './lib/collect.js';
import { extractProduct } from './lib/extract.js';
import { ApiError, call } from './lib/api.js';

const view = document.getElementById('view');
document.getElementById('opts').addEventListener('click', (e) => {
  e.preventDefault();
  chrome.runtime.openOptionsPage();
});

function el(tag, props = {}, ...kids) {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids.filter((k) => k != null));
  return n;
}
const show = (...nodes) => view.replaceChildren(...nodes);
const message = (text, kind = 'muted', ...extra) => show(el('p', { className: kind, textContent: text }), ...extra);
const money = (p, c) => `${c} ${p.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

async function settings() {
  const { server, token } = await chrome.storage.local.get(['server', 'token']);
  return server && token ? { server, token } : null;
}

async function main() {
  const cfg = await settings();
  if (!cfg) return message('Set your PriceRadar server and token first.', 'muted', el('button', { textContent: 'Open options', onclick: () => chrome.runtime.openOptionsPage() }));
  if (!(await chrome.permissions.contains({ origins: [`${cfg.server}/*`] }))) {
    return message('Permission for your PriceRadar server is missing.', 'muted', el('button', { textContent: 'Fix in options', onclick: () => chrome.runtime.openOptionsPage() }));
  }

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !/^https?:/.test(tab.url ?? '')) return message('Open a product page on a website first.');

  let signals;
  try {
    [{ result: signals }] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: collectSignals });
  } catch {
    return message('This page cannot be read (browser-internal or protected page).', 'error');
  }
  const found = extractProduct(signals);
  if (!found.found) return message(found.problems[0] ?? 'No product detected on this page.');
  const p = found.product;

  let lookup = null;
  try {
    lookup = await call(cfg, '/extension/lookup', { url: p.url, gtin: p.gtin ?? undefined, brand: p.brand ?? undefined, model: p.model ?? undefined });
  } catch (err) {
    if (err instanceof ApiError && err.kind !== 'validation') return message(err.message, 'error');
  }

  const rows = [['Name', p.title], ['Price', money(p.price, p.currency)], ['Brand', p.brand], ['Model', p.model], ['GTIN', p.gtin], ['Stock', p.available ? 'In stock' : 'Out of stock'], ['Detected via', found.source]].filter(([, v]) => v);
  const dl = el('dl', {}, ...rows.flatMap(([k, v]) => [el('dt', { textContent: k }), el('dd', { textContent: v })]));
  const status = el('p', { className: 'status' });
  const actions = el('div', { className: 'actions' });
  const open = (url) => chrome.tabs.create({ url });

  const known = lookup?.product;
  if (known) {
    status.textContent = lookup.tracked ? `Already tracked: ${known.name}` : `Known product (matched by ${lookup.matchedBy}): ${known.name}`;
    status.className = 'status ok';
    actions.append(el('button', { textContent: 'Open analytics', className: 'primary', onclick: () => open(known.url) }));
  }
  if (!lookup?.tracked) {
    const add = el('button', { textContent: 'Add to PriceRadar', className: known ? '' : 'primary' });
    add.addEventListener('click', async () => {
      add.disabled = true;
      add.textContent = 'Adding...';
      try {
        const r = await call(cfg, '/extension/track', { url: p.url, title: p.title, price: p.price, currency: p.currency, brand: p.brand ?? undefined, model: p.model ?? undefined, gtin: p.gtin ?? undefined, sku: p.sku ?? undefined, image: p.image ?? undefined, category: p.category ?? undefined, available: p.available });
        status.textContent = r.matchStatus === 'review' ? 'Added. It looks similar to an existing product, so a reviewer will confirm the match.' : r.outcome === 'created' ? 'Added to your watchlist.' : 'Already known; price recorded.';
        status.className = 'status ok';
        add.remove();
        actions.append(el('button', { textContent: 'Open analytics', className: 'primary', onclick: () => open(r.url) }));
      } catch (err) {
        status.textContent = err.message;
        status.className = 'status error';
        add.disabled = false;
        add.textContent = 'Try again';
      }
    });
    actions.append(add);
  }
  show(dl, ...found.problems.map((t) => el('p', { className: 'muted small', textContent: t })), status, actions);
}

main().catch((err) => message(`Unexpected error: ${err.message}`, 'error'));
