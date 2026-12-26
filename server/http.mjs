import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';

export class HttpError extends Error {
  constructor(status, message, code = null) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8', '.webmanifest': 'application/manifest+json' };

export const SECURITY_HEADERS = {
  'strict-transport-security': 'max-age=31536000',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
};
const CSP_APP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
export const CSP_DEMO = "default-src 'self'; style-src 'unsafe-inline'; img-src 'self'; frame-ancestors 'none'";

export function send(res, status, body, headers = {}) {
  res.writeHead(status, { ...SECURITY_HEADERS, ...headers });
  res.end(body);
}

export function sendJson(res, status, obj, headers = {}) {
  send(res, status, JSON.stringify(obj), { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
}

export async function readJson(req, limit = 65_536) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw new HttpError(413, 'Request body too large');
    chunks.push(c);
  }
  if (!size) return {};
  if (!/json/.test(req.headers['content-type'] || '')) throw new HttpError(415, 'Content-Type must be application/json');
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'Malformed JSON');
  }
}

export function corsHeaders(origin, allowed) {
  if (!origin) return {};
  const ok = /^(chrome|moz)-extension:\/\//.test(origin) || allowed.includes(origin);
  return ok ? { 'access-control-allow-origin': origin, vary: 'Origin', 'access-control-allow-headers': 'authorization, content-type', 'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS', 'access-control-max-age': '600' } : { vary: 'Origin' };
}

/** Serves a file from root; unknown non-asset paths fall back to index.html (SPA). */
export async function serveStatic(res, root, urlPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    throw new HttpError(400, 'Malformed URL');
  }
  const clean = normalize(decoded).replace(/^([/\\])+/, '');
  const file = join(root, clean || 'index.html');
  if (file !== root && !file.startsWith(root + sep)) throw new HttpError(403, 'Forbidden');
  let target = file;
  try {
    const st = await stat(target);
    if (st.isDirectory()) target = join(target, 'index.html');
  } catch {
    if (extname(clean)) throw new HttpError(404, 'Not found');
    target = join(root, 'index.html');
  }
  const body = await readFile(target);
  const ext = extname(target);
  send(res, 200, body, {
    'content-type': MIME[ext] || 'application/octet-stream',
    'content-security-policy': CSP_APP,
    'cache-control': ext === '.html' ? 'no-cache' : 'public, max-age=300',
  });
}
