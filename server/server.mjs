import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { HttpError, CSP_DEMO, SECURITY_HEADERS, corsHeaders, readJson, send, sendJson, serveStatic } from './http.mjs';
import { authenticate } from './auth.mjs';
import { createRateLimiter } from './ratelimit.mjs';
import { ValidationError, validate } from './validate.mjs';
import { buildRoutes } from './routes.mjs';
import { buildOpenApi, renderApiDocs } from './openapi.mjs';

const WEB_ROOT = fileURLToPath(new URL('../web', import.meta.url)).replace(/\/$/, '');

const compile = (path) => new RegExp('^' + path.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '/?$');

export function createApp(ctx) {
  const { cfg, db, log } = ctx;
  const routes = buildRoutes({ ...ctx, pipeline: ctx.pipeline, collector: ctx.collector }).map((r) => ({ ...r, re: compile(r.path) }));
  const spec = buildOpenApi(routes, { publicUrl: cfg.publicUrl });
  const docsHtml = renderApiDocs(spec);
  const limiter = createRateLimiter();

  const clientIp = (req) => (cfg.trustProxy && req.headers['x-forwarded-for'] ? String(req.headers['x-forwarded-for']).split(',').at(-1).trim() : req.socket.remoteAddress) || 'unknown';

  async function api(req, res, url, cors) {
    const path = url.pathname;
    const ip = clientIp(req);
    const lim = limiter.hit(`api:${ip}`, cfg.rateLimitPerMin);
    const login = path === '/api/auth/login' && req.method === 'POST' ? limiter.hit(`login:${ip}`, cfg.loginRateLimitPerMin) : null;
    const blocked = !lim.allowed ? lim : login && !login.allowed ? login : null;
    if (blocked) {
      return sendJson(res, 429, { error: { message: 'Too many requests' } }, { ...cors, 'retry-after': String(Math.ceil(blocked.resetMs / 1000)) });
    }
    if (path === '/api/openapi.json') return sendJson(res, 200, spec, cors);
    if (path === '/api/docs') return send(res, 200, docsHtml, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'" });

    let matched = null;
    let allowed = false;
    for (const r of routes) {
      const m = r.re.exec(path);
      if (!m) continue;
      allowed = true;
      if (r.method === req.method) {
        matched = { r, params: { ...m.groups } };
        break;
      }
    }
    if (!matched) throw new HttpError(allowed ? 405 : 404, allowed ? 'Method not allowed' : 'Not found');
    const { r, params } = matched;

    let user = null;
    if (r.auth !== 'none') {
      user = authenticate(db, req.headers.authorization);
      if (!user) throw new HttpError(401, 'Authentication required');
      if (r.auth === 'admin' && user.role !== 'admin') throw new HttpError(403, 'Admin role required');
    }
    const body = r.body ? validate(r.body, await readJson(req)) : req.method === 'GET' || req.method === 'DELETE' ? undefined : await readJson(req);
    const query = Object.fromEntries(url.searchParams);
    const out = await r.handler({ user, params, query, body });
    const envelope = out && typeof out.status === 'number' && 'body' in out;
    sendJson(res, envelope ? out.status : 200, envelope ? out.body : out, cors);
  }

  const handler = async (req, res) => {
    const started = Date.now();
    const reqId = randomUUID().slice(0, 8);
    // Appended, not resolved: a target such as `//` is a path here, and throwing outside the try would end the process.
    let url;
    try {
      url = new URL(`http://local${req.url}`);
    } catch {
      return send(res, 400, 'Bad request', { 'content-type': 'text/plain; charset=utf-8' });
    }
    const cors = url.pathname.startsWith('/api/') ? corsHeaders(req.headers.origin, [...cfg.allowedOrigins, cfg.publicUrl]) : {};
    try {
      if (req.method === 'OPTIONS' && url.pathname.startsWith('/api/')) {
        res.writeHead(204, { ...SECURITY_HEADERS, ...cors });
        return res.end();
      }
      if (url.pathname.startsWith('/api/')) await api(req, res, url, cors);
      else if (url.pathname.startsWith('/demo')) {
        if (req.method !== 'GET') throw new HttpError(405, 'Method not allowed');
        const r = ctx.demo.handle(url.pathname, Object.fromEntries(url.searchParams));
        send(res, r.status, r.body, { 'content-type': r.type, 'content-security-policy': CSP_DEMO, 'cache-control': 'no-store', ...(r.headers || {}) });
      } else if (req.method === 'GET' || req.method === 'HEAD') await serveStatic(res, WEB_ROOT, url.pathname);
      else throw new HttpError(405, 'Method not allowed');
    } catch (err) {
      if (res.headersSent) return res.destroy();
      if (err instanceof ValidationError) sendJson(res, 422, { error: { message: err.message, details: err.details } }, cors);
      else if (err instanceof HttpError) sendJson(res, err.status, { error: { message: err.message, code: err.code } }, { ...cors, ...(err.status === 401 ? { 'www-authenticate': 'Bearer' } : {}) });
      else if (err?.code === 'ENOENT') sendJson(res, 404, { error: { message: 'Not found' } }, cors);
      else {
        log.error('unhandled error', { reqId, path: url.pathname, error: err?.message, stack: err?.stack });
        sendJson(res, 500, { error: { message: 'Internal server error', requestId: reqId } }, cors);
      }
    } finally {
      if (url.pathname.startsWith('/api/')) log.info('request', { reqId, method: req.method, path: url.pathname, status: res.statusCode, ms: Date.now() - started });
    }
  };

  return { handler, spec, routes };
}

export function startServer(ctx) {
  const app = createApp(ctx);
  const server = createServer(app.handler);
  server.requestTimeout = 30_000;
  server.headersTimeout = 10_000;
  return new Promise((resolve) => server.listen(ctx.cfg.port, ctx.cfg.host, () => resolve({ server, app })));
}
