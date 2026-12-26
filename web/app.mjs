import { api, getToken, handleUnauthorized, setToken } from './api.mjs';
import { $, $$, html, icon, logoSvg, toast } from './ui.mjs';
import { hideTip } from './charts.mjs';

const VIEWS = {
  overview: () => import('./views/overview.mjs'),
  catalog: () => import('./views/catalog.mjs'),
  product: () => import('./views/product.mjs'),
  watchlists: () => import('./views/watchlists.mjs'),
  alerts: () => import('./views/alerts.mjs'),
  collection: () => import('./views/collection.mjs'),
  matching: () => import('./views/matching.mjs'),
  settings: () => import('./views/settings.mjs'),
};
const NAV = [
  ['overview', 'Market', 'radar', '#/'],
  ['catalog', 'Catalog', 'grid', '#/catalog'],
  ['watchlists', 'Watchlists', 'eye', '#/watchlists'],
  ['alerts', 'Alerts', 'bell', '#/alerts'],
  ['collection', 'Collection', 'pulse', '#/collection'],
  ['matching', 'Matching', 'link', '#/matching'],
  ['settings', 'Settings', 'gear', '#/settings'],
];
const TITLES = { overview: 'Market overview', catalog: 'Product catalog', product: 'Product', watchlists: 'Watchlists', alerts: 'Alerts', collection: 'Collection status', matching: 'Product matching', settings: 'Settings' };

const root = $('#root');
let me = null;
let cleanup = null;
let seq = 0;

handleUnauthorized(() => {
  setToken(null);
  me = null;
  location.hash = '#/login';
});

function logout() {
  setToken(null);
  me = null;
  cleanup?.();
  location.hash = '#/login';
  loginScreen();
}

function parseRoute() {
  const [path, qs = ''] = location.hash.replace(/^#/, '').split('?');
  const parts = path.split('/').filter(Boolean);
  return { name: parts[0] || 'overview', arg: parts[1], query: Object.fromEntries(new URLSearchParams(qs)) };
}

export function go(hash) {
  if (location.hash === hash) render();
  else location.hash = hash;
}

function loginScreen() {
  root.innerHTML = html`<main class="login" id="main" tabindex="-1"><form class="panel" id="login" novalidate>
    <div style="display:flex;gap:12px;align-items:center">${logoSvg(40)}<div><h1>PriceRadar</h1><span class="label">Market intelligence</span></div></div>
    <div class="field"><label for="em">Email</label><input id="em" type="email" autocomplete="username" required></div>
    <div class="field"><label for="pw">Password</label><input id="pw" type="password" autocomplete="current-password" required></div>
    <p class="muted" id="err" role="alert" style="margin:0;min-height:1.4em;color:var(--bad)"></p>
    <button class="btn primary" style="justify-content:center">Sign in</button>
    <div id="demo" class="muted" style="font-size:12px">The demo workspace is seeded with fictional stores. Credentials come from <code>npm run seed</code>.</div></form></main>`.s;
  $('#em').focus();
  api('/demo').then(({ demo }) => {
    const box = $('#demo');
    if (!demo || !box) return;
    box.innerHTML = html`<button type="button" class="btn" id="enter" style="width:100%;justify-content:center">Enter the public demo</button>
      <p style="margin:8px 0 0">Account <code>${demo.email}</code>, password <code>${demo.password}</code>. All stores are fictional and the data resets every ${demo.resetHours} hours.</p>`.s;
    $('#enter').addEventListener('click', () => {
      $('#em').value = demo.email;
      $('#pw').value = demo.password;
      $('#login').requestSubmit();
    });
  }).catch(() => {});
  $('#login').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const r = await api('/auth/login', { method: 'POST', body: { email: $('#em').value, password: $('#pw').value } });
      setToken(r.token);
      location.hash = '#/';
      boot();
    } catch (err) {
      $('#err').textContent = err.status === 429 ? 'Too many attempts. Wait a minute.' : err.message;
    }
  });
}

async function shell() {
  root.innerHTML = html`<div id="app">
    <nav class="rail" aria-label="Main"><a class="brand" href="#/">${logoSvg(30)}<span>PriceRadar<small>MARKET INTELLIGENCE</small></span></a>
      ${NAV.map(([id, label, ic, href]) => html`<a class="nav" data-nav="${id}" href="${href}">${icon(ic)}<span>${label}</span></a>`)}
      <div class="spacer"></div><div class="foot">${me.email}<br><span id="demodate" class="mono"></span></div></nav>
    <main id="main" tabindex="-1"><div class="top"><h1 id="title"></h1><span class="chip live" id="clock" title="Demo clock"></span>
      <button class="bell" id="bell" aria-label="Notifications">${icon('bell')}<b id="badge" hidden></b></button></div><div id="view"><p class="loading">Loading...</p></div></main></div>`.s;
  $('#bell').addEventListener('click', () => (location.hash = '#/alerts?tab=feed'));
  refreshBell();
}

export async function refreshBell() {
  try {
    const n = await api('/notifications');
    const b = $('#badge');
    if (b) {
      b.hidden = !n.unread;
      b.textContent = n.unread > 99 ? '99+' : n.unread;
      // The accessible name has to contain the visible count.
      $('#bell').setAttribute('aria-label', n.unread ? `Notifications ${b.textContent}` : 'Notifications');
    }
  } catch {
    // The bell is decorative; a failed poll must not interrupt the page.
  }
}

async function render() {
  if (!me) return;
  const my = ++seq;
  const route = parseRoute();
  if (route.name === 'login') {
    location.hash = '#/';
    return;
  }
  const name = VIEWS[route.name] ? route.name : 'overview';
  cleanup?.();
  cleanup = null;
  hideTip();
  $$('.rail a.nav').forEach((a) => (a.dataset.nav === (name === 'product' ? 'catalog' : name) ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
  $('#title').textContent = TITLES[name];
  document.title = `${TITLES[name]} - PriceRadar`;
  const view = $('#view');
  view.innerHTML = '<p class="loading">Loading...</p>';
  try {
    const mod = await VIEWS[name]();
    const fresh = document.createElement('div');
    const out = await mod.default(fresh, { api, me, go, toast, refreshBell, logout, setTitle: (t) => ($('#title').textContent = t) }, route);
    if (my !== seq) return out?.();
    view.replaceChildren(fresh);
    cleanup = out;
    window.scrollTo({ top: 0 });
  } catch (err) {
    if (my === seq) view.innerHTML = html`<div class="panel"><h2>Something went wrong</h2><p class="muted">${err.message}</p></div>`.s;
  }
}

async function boot() {
  if (!getToken()) return loginScreen();
  try {
    me = await api('/me');
  } catch {
    return loginScreen();
  }
  await shell();
  $('#clock').textContent = `demo date ${me.demoDate}`;
  render();
}

// The hash is the route, so the skip link moves focus instead of changing it.
$('.skip').addEventListener('click', (e) => {
  e.preventDefault();
  $('#main')?.focus();
});
window.addEventListener('hashchange', () => {
  if (parseRoute().name === 'login') return me ? (location.hash = '#/') : loginScreen();
  render();
});
setInterval(() => document.visibilityState === 'visible' && me && refreshBell(), 30_000);
boot();
