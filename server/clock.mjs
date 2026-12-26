import { getSetting, setSetting } from './db.mjs';

export const DAY_MS = 86_400_000;

/** Demo clock: real time plus an operator-controlled offset used to replay market days. */
export function createClock(db) {
  return {
    now: () => new Date(Date.now() + Number(getSetting(db, 'clock_offset_ms', 0))),
    advanceDays(days) {
      setSetting(db, 'clock_offset_ms', Number(getSetting(db, 'clock_offset_ms', 0)) + days * DAY_MS);
    },
  };
}

export const isoDay = (d) => d.toISOString().slice(0, 10);
export const dayStart = (iso) => Date.parse(iso.slice(0, 10) + 'T00:00:00Z');
export const addDays = (isoDate, n) => isoDay(new Date(dayStart(isoDate) + n * DAY_MS));
