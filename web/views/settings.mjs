import { $, ago, html, icon } from '../ui.mjs';

export default async function (rootEl, { api, me, toast, go, logout }) {
  const { tokens } = await api('/tokens');
  let fresh = null;
  const draw = () => {
    rootEl.innerHTML = html`<div class="stack">
    <section class="panel"><header><h2>Account</h2></header><div class="rows"><div class="row"><span class="muted">Signed in as</span><span></span><b>${me.email}</b></div>
      <div class="row"><span class="muted">Role</span><span></span><span class="chip">${me.role}</span></div></div><div style="margin-top:12px"><button class="btn" id="out">Sign out</button></div></section>
    <section class="panel"><header><h2>API tokens</h2><span class="label">for the browser extension</span></header>
      ${fresh ? html`<div class="note warn" style="margin-bottom:12px"><b>Copy this token now.</b> It is shown once and cannot be recovered.<pre class="code" id="tk">${fresh}</pre><button class="btn sm" id="copy">Copy token</button></div>` : ''}
      <form id="nt" class="form-row" style="margin-bottom:12px"><div class="field"><label for="tn">Token name</label><input id="tn" type="text" maxlength="60" placeholder="Chrome on laptop" required></div><button class="btn primary">${icon('plus')} Create token</button></form>
      ${tokens.length ? html`<div class="scroll" tabindex="0" role="region" aria-label="API tokens"><table><thead><tr><th>Name</th><th>Created</th><th>Last used</th><th><span class="sr">Revoke</span></th></tr></thead><tbody>${tokens.map((t) => html`<tr><td>${t.name}</td><td class="muted">${t.createdAt.slice(0, 10)}</td><td class="muted">${t.lastUsedAt ? ago(t.lastUsedAt) : 'never'}</td><td><button class="btn sm danger" data-del="${t.id}">Revoke</button></td></tr>`)}</tbody></table></div>` : html`<p class="muted">No tokens yet.</p>`}</section>
    <section class="panel"><header><h2>Browser extension</h2></header><ol class="steps">
      <li><b>Load it.</b> Open <code>chrome://extensions</code>, enable Developer mode, choose Load unpacked and select the <code>extension/</code> folder of this project.</li>
      <li><b>Point it here.</b> Open the extension options and set the server URL to <code>${location.origin}</code>. The browser asks for permission for that origin only.</li>
      <li><b>Paste a token</b> created above, then save. The extension only talks to your server and only reads a page when you click its button.</li>
      <li><b>Use it.</b> On a product page click the toolbar icon, review the detected data, then Add to PriceRadar.</li></ol></section>
    <section class="panel"><header><h2>API</h2></header><p class="muted">Interactive reference at <a href="/api/docs" target="_blank" rel="noopener">/api/docs</a>, machine readable spec at <a href="/api/openapi.json" target="_blank" rel="noopener">/api/openapi.json</a>. Authenticate with <code>Authorization: Bearer &lt;token&gt;</code>.</p></section></div>`.s;
    $('#out', rootEl).addEventListener('click', async () => {
      await api('/auth/logout', { method: 'POST', body: {} }).catch(() => {});
      logout();
    });
    $('#nt', rootEl).addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        fresh = (await api('/tokens', { method: 'POST', body: { name: $('#tn', rootEl).value } })).token;
        tokens.splice(0, tokens.length, ...(await api('/tokens')).tokens);
        draw();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
    $('#copy', rootEl)?.addEventListener('click', () => navigator.clipboard.writeText(fresh).then(() => toast('Token copied', 'success')));
    rootEl.querySelectorAll('[data-del]').forEach((b) =>
      b.addEventListener('click', async () => {
        await api(`/tokens/${b.dataset.del}`, { method: 'DELETE' });
        go('#/settings');
      }),
    );
  };
  draw();
}
