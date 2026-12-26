import { html, icon, money } from '../ui.mjs';

export default async function (rootEl, { api, me, toast, go }) {
  const { items } = await api('/mappings/review');
  const admin = me.role === 'admin';
  rootEl.innerHTML = html`<div class="stack"><section class="panel"><header><h2>Listings awaiting a decision</h2><span class="label">${items.length} in queue</span></header>
    <p class="note" style="margin-bottom:12px">The matcher joins a listing to a product automatically only on a verified GTIN, or an exact brand and model with compatible specifications and colour. Title similarity alone is never trusted: those listings wait here and stay out of price comparisons and forecasts until confirmed.</p>
    ${items.length ? html`<div class="scroll" tabindex="0" role="region" aria-label="Listings awaiting a decision"><table><thead><tr><th>Store listing</th><th>Proposed product</th><th>Why</th><th class="num">Confidence</th><th><span class="sr">Decision</span></th></tr></thead><tbody>
      ${items.map((i) => html`<tr><td><b>${i.title}</b><div class="muted" style="font-size:12px">${i.store} · ${money(i.price)}</div></td>
        <td><a href="#/product/${i.productId}">${i.productName}</a><div class="muted" style="font-size:12px">${i.brand}${i.gtin ? ` · GTIN ${i.gtin}` : ''}</div></td>
        <td class="muted">${i.note ?? i.method}</td><td class="num">${Math.round(i.confidence * 100)}%</td>
        <td style="white-space:nowrap">${admin ? html`<button class="btn sm primary" data-act="confirm" data-id="${i.id}">${icon('check')} Same product</button> <button class="btn sm danger" data-act="reject" data-id="${i.id}">Different</button>` : html`<span class="muted">admin only</span>`}</td></tr>`)}
      </tbody></table></div>` : html`<p class="empty">The queue is empty. Every listing was matched with confidence.</p>`}</section></div>`.s;
  rootEl.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    try {
      await api(`/mappings/${b.dataset.id}/${b.dataset.act}`, { method: 'POST', body: {} });
      toast(b.dataset.act === 'confirm' ? 'Listing merged into the product' : 'Listing split into its own product', 'success');
      go('#/matching');
    } catch (err) {
      toast(err.message, 'error');
    }
  });
}
