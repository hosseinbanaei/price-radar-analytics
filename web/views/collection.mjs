import { $, ago, html } from '../ui.mjs';

const STATUS = { succeeded: ['good', 'ok'], failed: ['bad', 'fail'], dead: ['bad', 'fail'], running: ['warn', 'run'], queued: ['info', 'run'] };

export default async function (rootEl, { api, me, toast, go }) {
  const admin = me.role === 'admin';
  const load = () => Promise.all([api('/collection/status'), api('/collection/jobs', { query: { limit: 25 } })]);

  const draw = ([status, { jobs }]) => {
    const real = new Date().toISOString();
    rootEl.innerHTML = html`<div class="stack">
      <div class="kpis">
        <div class="kpi"><div class="label">Demo date</div><div class="v">${status.demoDate}</div><div class="s">${admin ? 'advance to replay a market day' : 'set by the operator'}</div></div>
        <div class="kpi"><div class="label">Observations</div><div class="v">${status.totals.snapshots.toLocaleString('en-US')}</div><div class="s">since ${status.totals.first?.slice(0, 10) ?? '-'}</div></div>
        <div class="kpi"><div class="label">Scheduler</div><div class="v" style="font-size:20px">${status.scheduler.enabled ? 'on' : 'off'}</div><div class="s">checks every ${status.scheduler.tickSeconds}s</div></div>
        <div class="kpi"><div class="label">Open jobs</div><div class="v">${status.stores.reduce((n, s) => n + s.openJobs, 0)}</div><div class="s">queued or running</div></div></div>
      ${admin ? html`<section class="panel"><header><h2>Operator tools</h2></header><div style="display:flex;gap:10px;flex-wrap:wrap">
        <button class="btn" id="run">Collect all stores now</button><button class="btn primary" id="adv">Advance demo clock by 1 day and collect</button></div>
        <p class="note" style="margin-top:10px">Advancing the clock makes the demo storefronts publish the next day's simulated prices, runs a collection, evaluates alert rules and invalidates forecasts. Collectors obey each store's robots.txt and crawl delay.</p></section>` : ''}
      <div class="grid g3">${status.stores.map((s) => html`<section class="panel"><header><h2><i class="dot ${s.last ? STATUS[s.last.status][1] : ''}"></i>${s.name}</h2><span class="chip ${s.enabled ? 'good' : ''}">${s.adapter}</span></header>
        <div class="rows">
          <div class="row"><span class="muted">Last success</span><span></span><span class="mono">${ago(s.lastSuccessAt, real)}</span></div>
          <div class="row"><span class="muted">Success rate (20 runs)</span><span></span><span class="mono">${s.successRate == null ? '-' : `${s.successRate}%`}</span></div>
          <div class="row"><span class="muted">Listings / in stock</span><span></span><span class="mono">${s.listings} / ${s.inStock}</span></div>
          <div class="row"><span class="muted">Awaiting review</span><span></span><span class="mono">${s.review ? html`<a href="#/matching">${s.review}</a>` : 0}</span></div>
          <div class="row"><span class="muted">Refresh interval</span><span></span><span class="mono">${s.refreshMinutes} min</span></div></div>
        ${s.last?.error ? html`<p class="note warn" style="margin-top:10px">${s.last.error}</p>` : ''}
        ${admin ? html`<button class="btn sm" style="margin-top:12px" data-run="${s.slug}">Collect now</button>` : ''}</section>`)}</div>
      <section class="panel"><header><h2>Recent jobs</h2><span class="label">retries use exponential backoff, max 3 attempts</span></header><div class="scroll" tabindex="0" role="region" aria-label="Recent jobs"><table><thead><tr><th>#</th><th>Store</th><th>Kind</th><th>Status</th><th class="num">Attempts</th><th class="num">Seen</th><th class="num">Changed</th><th class="num">Rejected</th><th>Finished</th><th>Note</th></tr></thead><tbody>
      ${jobs.map((j) => html`<tr><td class="mono">${j.id}</td><td>${j.store}</td><td>${j.kind} <span class="faint">${j.trigger}</span></td><td><span class="chip ${STATUS[j.status][0]}">${j.status}</span></td><td class="num">${j.attempts}/${j.maxAttempts}</td><td class="num">${j.itemsSeen}</td><td class="num">${j.itemsChanged}</td><td class="num">${j.itemsRejected}</td><td class="muted">${ago(j.finishedAt, real)}</td><td class="muted" style="max-width:260px">${j.error ?? ''}</td></tr>`)}
      </tbody></table></div></section></div>`.s;
  };

  const open = (d) => d[0].stores.some((s) => s.openJobs);
  const first = await load();
  draw(first);
  let timer = null;
  const poll = () => {
    if (timer) return;
    timer = setInterval(async () => {
      if (document.hidden) return;
      try {
        const d = await load();
        draw(d);
        if (!open(d)) stopPolling();
      } catch {
        stopPolling();
      }
    }, 2500);
  };
  const stopPolling = () => {
    clearInterval(timer);
    timer = null;
  };
  if (open(first)) poll();

  rootEl.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    try {
      if (b.id === 'adv') {
        b.disabled = true;
        b.textContent = 'Collecting...';
        const r = await api('/demo/advance', { method: 'POST', body: {} });
        toast(`Demo date is now ${r.demoDate}`, 'success');
        me.demoDate = r.demoDate;
        $('#clock').textContent = `demo date ${r.demoDate}`;
        go('#/collection');
      } else if (b.id === 'run' || b.dataset.run) {
        await api('/collection/run', { method: 'POST', body: b.dataset.run ? { store: b.dataset.run } : {} });
        toast('Collection queued');
        poll();
      }
    } catch (err) {
      toast(err.message, 'error');
      go('#/collection');
    }
  });
  return stopPolling;
}
