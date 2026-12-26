import { call, normalizeServer } from './lib/api.js';

const $ = (id) => document.getElementById(id);
const msg = (t, cls) => Object.assign($('msg'), { textContent: t, className: cls });

chrome.storage.local.get(['server', 'token']).then(({ server, token }) => {
  if (server) $('server').value = server;
  if (token) $('token').value = token;
});

$('f').addEventListener('submit', async (e) => {
  e.preventDefault();
  let server;
  try {
    server = normalizeServer($('server').value);
  } catch (err) {
    return msg(err.message, 'error');
  }
  // Must run in the click handler's user gesture: ask for this one origin only.
  const granted = await chrome.permissions.request({ origins: [`${server}/*`] });
  if (!granted) return msg('Access to the server was not granted, so the extension cannot talk to it.', 'error');
  const token = $('token').value.trim();
  try {
    await call({ server, token }, '/me');
  } catch (err) {
    return msg(err.message, 'error');
  }
  await chrome.storage.local.set({ server, token });
  msg('Saved. The server answered and the token works.', 'ok');
});
