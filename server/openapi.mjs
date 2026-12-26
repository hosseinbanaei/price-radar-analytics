const toJsonSchema = (sc) => {
  switch (sc.type) {
    case 'string': return { type: 'string', ...(sc.max ? { maxLength: sc.max } : {}) };
    case 'integer': return { type: 'integer', ...(sc.min !== undefined ? { minimum: sc.min } : {}), ...(sc.max !== undefined ? { maximum: sc.max } : {}) };
    case 'number': return { type: 'number', ...(sc.min !== undefined ? { minimum: sc.min } : {}), ...(sc.max !== undefined ? { maximum: sc.max } : {}) };
    case 'boolean': return { type: 'boolean' };
    case 'enum': return { type: 'string', enum: sc.values };
    case 'array': return { type: 'array', items: toJsonSchema(sc.items) };
    case 'object': return { type: 'object', properties: Object.fromEntries(Object.entries(sc.fields).map(([k, v]) => [k, toJsonSchema(v)])), required: Object.entries(sc.fields).filter(([, v]) => !v.optional).map(([k]) => k) };
    default: return {};
  }
};

export function buildOpenApi(routes, { publicUrl }) {
  const paths = {};
  for (const r of routes) {
    const path = r.path.replace(/:(\w+)/g, '{$1}');
    const params = [...r.path.matchAll(/:(\w+)/g)].map((m) => ({ name: m[1], in: 'path', required: true, schema: { type: 'integer' } }));
    for (const [name, description] of Object.entries(r.query ?? {})) params.push({ name, in: 'query', description, schema: { type: 'string' } });
    (paths[path] ??= {})[r.method.toLowerCase()] = {
      tags: [r.tag],
      summary: r.summary,
      ...(params.length ? { parameters: params } : {}),
      ...(r.body ? { requestBody: { required: true, content: { 'application/json': { schema: toJsonSchema(r.body) } } } } : {}),
      ...(r.auth !== 'none' ? { security: [{ bearer: [] }] } : {}),
      'x-required-role': r.auth === 'admin' ? 'admin' : undefined,
      responses: { 200: { description: 'OK' }, ...(r.body ? { 422: { description: 'Validation failed' } } : {}), ...(r.auth !== 'none' ? { 401: { description: 'Missing or invalid token' } } : {}), 429: { description: 'Rate limited' } },
    };
  }
  return {
    openapi: '3.0.3',
    info: { title: 'PriceRadar API', version: '1.0.0', description: 'Price monitoring and market analytics. Prices are integer cents unless a field says otherwise. Dates are UTC.' },
    servers: [{ url: publicUrl }],
    components: { securitySchemes: { bearer: { type: 'http', scheme: 'bearer', description: 'Session token from /api/auth/login or an API token (pr_...) created in Settings.' } } },
    paths,
  };
}

const esc = (v) => String(v).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/** Static HTML reference rendered from the same spec; no scripts, so it works under the strict CSP. */
export function renderApiDocs(spec) {
  const byTag = new Map();
  for (const [path, ops] of Object.entries(spec.paths)) {
    for (const [method, op] of Object.entries(ops)) (byTag.get(op.tags[0]) ?? byTag.set(op.tags[0], []).get(op.tags[0])).push({ path, method, op });
  }
  const sections = [...byTag].map(([tag, ops]) => `<h2>${esc(tag)}</h2>${ops.map(({ path, method, op }) => `
<section><h3><span class="m ${method}">${method.toUpperCase()}</span> <code>${esc(path)}</code>${op.security ? '' : ' <em>public</em>'}${op['x-required-role'] ? ' <em>admin</em>' : ''}</h3><p>${esc(op.summary)}</p>
${op.parameters ? `<ul>${op.parameters.map((p) => `<li><code>${esc(p.name)}</code> (${p.in})${p.description ? ` - ${esc(p.description)}` : ''}</li>`).join('')}</ul>` : ''}
${op.requestBody ? `<pre>${esc(JSON.stringify(op.requestBody.content['application/json'].schema.properties, null, 1))}</pre>` : ''}</section>`).join('')}`).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>PriceRadar API</title>
<style>body{margin:0;background:#0a1012;color:#d7e5e0;font:15px/1.55 system-ui,sans-serif}main{max-width:860px;margin:0 auto;padding:32px 20px 80px}h1{font-size:28px;margin:0 0 6px}h2{margin:36px 0 8px;color:#9dff6a;font-size:14px;letter-spacing:.14em;text-transform:uppercase}
section{border-top:1px solid #1e2f33;padding:12px 0}h3{margin:0;font-size:15px}code,pre{font-family:ui-monospace,monospace;font-size:13px}pre{background:#101b1e;padding:10px;border-radius:6px;overflow:auto}
.m{display:inline-block;min-width:54px;text-align:center;border-radius:4px;padding:1px 6px;font-size:11px;font-weight:700;background:#26434a}.m.post{background:#2b4b1d}.m.delete{background:#5a2a2a}.m.put,.m.patch{background:#4b3d1d}em{color:#7f9a93;font-size:12px;margin-left:6px}p{margin:4px 0;color:#9bb3ac}a{color:#4cc9f0}</style></head>
<body><main><h1>PriceRadar API</h1><p>${esc(spec.info.description)} Authenticate with <code>Authorization: Bearer &lt;token&gt;</code>. Machine readable: <a href="/api/openapi.json">openapi.json</a>.</p>${sections}</main></body></html>`;
}
