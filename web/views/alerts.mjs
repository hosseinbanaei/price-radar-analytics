import { $, $$, dateLabel, esc, html, icon, raw } from '../ui.mjs';

const LABEL = { price_drop: 'Price drop', price_increase: 'Price increase', target_price: 'Target price', back_in_stock: 'Back in stock', market_move: 'Market move' };
const UNIT = { price_drop: '%', price_increase: '%', market_move: '%' };

export default async function (rootEl, { api, toast, go, refreshBell }, route) {
  const tab = route.query.tab === 'feed' ? 'feed' : 'rules';
  const [{ rules }, feed, { products }, { categories }] = await Promise.all([api('/alert-rules'), api('/notifications'), api('/products'), api('/categories')]);
  const scopeOf = (r) => (r.productName ? r.productName : r.category ? `Category: ${r.category}` : 'Any product on my watchlists');

  const feedPanel = html`<section class="panel"><header><h2>Notifications</h2>${feed.unread ? raw('<button class="btn sm" id="readall">Mark all read</button>') : ''}</header>
    ${feed.notifications.length
      ? feed.notifications.map((n) => html`<div class="notif ${n.readAt ? '' : 'unread'}"><b>${n.productId ? raw(html`<a href="#/product/${n.productId}">${n.title}</a>`.s) : n.title}</b><span>${n.body}</span><span class="faint mono">${dateLabel(n.createdAt)}</span></div>`)
      : html`<p class="empty">Nothing yet. Alerts fire when collection finds a matching change. As an admin, advance the demo day on the Collection page to see it happen.</p>`}</section>`;

  const rulesPanel = html`<div class="stack"><section class="panel"><header><h2>New alert</h2></header>
    <form id="nr" class="form-row"><div class="field"><label for="t">Type</label><select id="t">${Object.entries(LABEL).map(([k, v]) => html`<option value="${k}">${v}</option>`)}</select></div>
      <div class="field"><label for="s">Applies to</label><select id="s"></select></div>
      <div class="field" id="thf"><label for="th" id="thl">Percent change (%)</label><input id="th" type="number" step="0.01" min="0.01" value="5"></div>
      <div class="field"><label for="cd">Cooldown (hours)</label><input id="cd" type="number" min="0" max="720" value="12"></div>
      <button class="btn primary">${icon('plus')} Add rule</button></form>
    <p class="note" style="margin-top:12px">Price alerts compare the best in-stock price across stores before and after each collection run. A cooldown stops the same rule from firing repeatedly. Notifications appear here; an optional signed webhook adapter can forward them (see the setup guide).</p></section>
    <section class="panel"><header><h2>Rules</h2></header>${rules.length
      ? html`<div class="scroll" tabindex="0" role="region" aria-label="Alert rules"><table><thead><tr><th>Type</th><th>Applies to</th><th class="num">Threshold</th><th class="num">Cooldown</th><th><span class="sr">State</span></th><th><span class="sr">Delete</span></th></tr></thead><tbody>
        ${rules.map((r) => html`<tr><td>${LABEL[r.type]}</td><td>${r.productId ? html`<a href="#/product/${r.productId}">${scopeOf(r)}</a>` : scopeOf(r)}</td>
          <td class="num">${r.threshold == null ? '-' : r.type === 'target_price' ? `$${r.threshold}` : `${r.threshold}${UNIT[r.type]}`}</td><td class="num">${r.cooldownHours} h</td>
          <td><button class="btn sm" data-toggle="${r.id}" data-on="${r.enabled}">${r.enabled ? 'Enabled' : 'Paused'}</button></td>
          <td><button class="btn sm danger" data-del="${r.id}" aria-label="Delete rule">${icon('x')}</button></td></tr>`)}</tbody></table></div>`
      : html`<p class="empty">No rules yet.</p>`}</section></div>`;

  rootEl.innerHTML = html`<div class="tabs" role="tablist"><button role="tab" aria-selected="${tab === 'rules'}" data-tab="rules">Rules <span class="badge">${rules.length}</span></button>
    <button role="tab" aria-selected="${tab === 'feed'}" data-tab="feed">Notifications ${feed.unread ? html`<span class="badge" style="background:var(--amber);color:#1b1200">${feed.unread}</span>` : ''}</button></div>
    ${tab === 'feed' ? feedPanel : rulesPanel}`.s;

  $$('[data-tab]', rootEl).forEach((b) => b.addEventListener('click', () => go(`#/alerts?tab=${b.dataset.tab}`)));
  $('#readall', rootEl)?.addEventListener('click', async () => {
    await api('/notifications/read', { method: 'POST', body: {} });
    refreshBell();
    go('#/alerts?tab=feed');
  });
  if (tab === 'feed') return;

  const sync = () => {
    const t = $('#t', rootEl).value;
    $('#s', rootEl).innerHTML =
      t === 'market_move'
        ? `<option value="">Every category</option>${categories.map((c) => `<option value="cat:${esc(c.name)}">${esc(c.name)}</option>`).join('')}`
        : `<option value="">Any product on my watchlists</option>${products.map((p) => `<option value="p:${p.id}">${esc(p.name)}</option>`).join('')}`;
    $('#thf', rootEl).hidden = t === 'back_in_stock';
    $('#thl', rootEl).textContent = t === 'target_price' ? 'Target price ($)' : 'Percent change (%)';
  };
  $('#t', rootEl).addEventListener('change', sync);
  sync();
  $('#nr', rootEl).addEventListener('submit', async (e) => {
    e.preventDefault();
    const t = $('#t', rootEl).value;
    const scope = $('#s', rootEl).value;
    try {
      await api('/alert-rules', {
        method: 'POST',
        body: {
          type: t,
          ...(scope.startsWith('p:') ? { productId: Number(scope.slice(2)) } : {}),
          ...(scope.startsWith('cat:') ? { category: scope.slice(4) } : {}),
          ...(t === 'back_in_stock' ? {} : { threshold: Number($('#th', rootEl).value) }),
          cooldownHours: Number($('#cd', rootEl).value),
        },
      });
      toast('Rule added', 'success');
      go('#/alerts');
    } catch (err) {
      toast(err.message, 'error');
    }
  });
  rootEl.addEventListener('click', async (e) => {
    const t = e.target.closest('[data-toggle]');
    const d = e.target.closest('[data-del]');
    try {
      if (t) await api(`/alert-rules/${t.dataset.toggle}`, { method: 'PATCH', body: { enabled: t.dataset.on !== 'true' } });
      else if (d) await api(`/alert-rules/${d.dataset.del}`, { method: 'DELETE' });
      else return;
      go('#/alerts');
    } catch (err) {
      toast(err.message, 'error');
    }
  });
}
