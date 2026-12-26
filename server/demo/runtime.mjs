import { getSetting } from '../db.mjs';
import { dayStart, DAY_MS } from '../clock.mjs';
import { renderDemo } from './storefronts.mjs';

/** Binds the pure storefront renderer to the database clock and a failure counter. */
export function createDemoRuntime({ db, clock, failureRate = 0 }) {
  let counter = 0;
  const dayIndex = () => {
    const origin = getSetting(db, 'sim_origin');
    return origin ? Math.floor((clock.now().getTime() - dayStart(origin)) / DAY_MS) : 0;
  };
  const handle = (path, query = {}) => renderDemo({ path, query, dayIndex: dayIndex(), failureRate, counter: counter++ });
  return {
    handle,
    dayIndex,
    setFailureRate: (r) => (failureRate = r),
    /** A fetch implementation that answers /demo/* locally without sockets. */
    fetch: async (url) => {
      const u = new URL(url);
      const r = handle(u.pathname, Object.fromEntries(u.searchParams));
      return new Response(r.body, { status: r.status, headers: { 'content-type': r.type, ...(r.headers || {}) } });
    },
  };
}
