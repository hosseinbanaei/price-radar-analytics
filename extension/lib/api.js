export class ApiError extends Error {
  constructor(message, kind) {
    super(message);
    this.kind = kind; // 'network' | 'auth' | 'validation' | 'server'
  }
}

/** Server URLs must be https, except for local development hosts. */
export function normalizeServer(input) {
  let u;
  try {
    u = new URL(input.trim());
  } catch {
    throw new Error('Enter a full URL such as https://radar.example.com');
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) throw new Error('Use https (plain http is allowed only for localhost).');
  return u.origin;
}

export async function call({ server, token }, path, body, fetchImpl = fetch) {
  let res;
  try {
    res = await fetchImpl(`${server}/api${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new ApiError('Cannot reach the PriceRadar server. Check the URL in the extension options.', 'network');
  }
  const data = await res.json().catch(() => ({}));
  if (res.ok) return data;
  if (res.status === 401) throw new ApiError('The token was rejected. Create a new one in PriceRadar Settings.', 'auth');
  if (res.status === 429) throw new ApiError('Too many requests. Try again in a minute.', 'server');
  const detail = data?.error?.details?.map((d) => `${d.path} ${d.message}`).join('; ');
  throw new ApiError(detail || data?.error?.message || `Server error (${res.status})`, res.status === 422 ? 'validation' : 'server');
}
