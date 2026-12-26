import { $, html, icon } from '../ui.mjs';
import { productCard } from './catalog.mjs';

export default async function (rootEl, { api, toast, go }) {
  const { watchlists } = await api('/watchlists');
  rootEl.innerHTML = html`<div class="stack">
    <form id="new" class="toolbar" style="margin:0"><div class="grow"><label class="sr" for="nm">New watchlist name</label><input id="nm" type="text" maxlength="60" placeholder="New watchlist, e.g. Home office" required></div><button class="btn primary">${icon('plus')} Create</button></form>
    ${watchlists.length ? watchlists.map((l) => html`<section class="panel"><header><h2>${l.name}</h2><span class="label">${l.items.length} product${l.items.length === 1 ? '' : 's'}</span>
      <button class="btn sm danger" data-del="${l.id}" aria-label="Delete watchlist ${l.name}">Delete</button></header>
      ${l.items.length ? html`<div class="cards">${l.items.map((p) => html`<div>${productCard(p)}<button class="btn sm danger" style="margin-top:6px" data-rm="${l.id}:${p.id}">Remove</button></div>`)}</div>` : html`<p class="empty">Empty. Use the Track button on a product page or the browser extension.</p>`}</section>`) : html`<p class="empty">No watchlists yet. Create one above.</p>`}</div>`.s;
  $('#new', rootEl).addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/watchlists', { method: 'POST', body: { name: $('#nm', rootEl).value } });
      go('#/watchlists');
    } catch (err) {
      toast(err.message, 'error');
    }
  });
  rootEl.addEventListener('click', async (e) => {
    const del = e.target.closest('[data-del]');
    const rm = e.target.closest('[data-rm]');
    try {
      if (del && confirm('Delete this watchlist? Alerts on its products keep working.')) await api(`/watchlists/${del.dataset.del}`, { method: 'DELETE' });
      else if (rm) {
        const [list, product] = rm.dataset.rm.split(':');
        await api(`/watchlists/${list}/items/${product}`, { method: 'DELETE' });
      } else return;
      go('#/watchlists');
    } catch (err) {
      toast(err.message, 'error');
    }
  });
}
