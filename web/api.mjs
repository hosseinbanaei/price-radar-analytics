const KEY = 'priceradar.token';
export const getToken = () => localStorage.getItem(KEY);
export const setToken = (t) => (t ? localStorage.setItem(KEY, t) : localStorage.removeItem(KEY));

export class ApiError extends Error {
  constructor(status, message, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

let onUnauthorized = () => {};
export const handleUnauthorized = (fn) => (onUnauthorized = fn);

export async function api(path, { method = 'GET', body, query } = {}) {
  const qs = query ? '?' + new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined && v !== '' && v !== null)) : '';
  const res = await fetch(`/api${path}${qs}`, {
    method,
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(getToken() ? { authorization: `Bearer ${getToken()}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = res.status === 204 ? null : await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && path !== '/auth/login') onUnauthorized();
    const d = data?.error?.details;
    throw new ApiError(res.status, d?.length ? d.map((x) => `${x.path || 'body'} ${x.message}`).join('; ') : data?.error?.message || `Request failed (${res.status})`, d);
  }
  return data;
}
