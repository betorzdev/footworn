/* The times the counter was down: a stretch of one Madrid day of one site when hits were posted
   and never written (D1 over its daily cap, say), with the pageviews and visitors it missed as
   the owner estimated them from outside. Written by hand (tools/gap-add.js), read with the days
   of the history strip (`days` in src/stats.js). Never added into the counts: shown beside them. */

import { dayOf } from './clock.js';

const NOTE_MAX = 140;
const count = n => n == null || n === '' ? null : Number.isInteger(Number(n)) && Number(n) >= 0 ? Number(n) : NaN;

/* `{ site, since, until, hits?, visitors?, note? }` (unix seconds; `until` is when hits were
   written again, so a stretch to midnight ends on the next day's first second) -> `{ gap }` with
   its Madrid day, or `{ error }`. */
export function validateGap(g) {
  if (!g || typeof g.site !== 'string' || !g.site) return { error: 'site' };
  const since = Number(g.since), until = Number(g.until);
  if (!Number.isInteger(since) || !Number.isInteger(until) || until <= since) return { error: 'since and until: unix seconds, until after since' };
  const day = dayOf(since);
  if (dayOf(until - 1) !== day) return { error: `a gap stays inside one Madrid day: this one runs from ${day} into ${dayOf(until - 1)}, so split it at midnight` };
  const hits = count(g.hits), visitors = count(g.visitors);
  if (Number.isNaN(hits) || Number.isNaN(visitors)) return { error: 'hits and visitors: whole numbers, 0 or more' };
  const note = g.note == null ? null : String(g.note).trim().slice(0, NOTE_MAX) || null;
  return { gap: { site: g.site, day, since, until, hits, visitors, note } };
}

/* The statement that keeps one (or replaces the one with the same start). */
export function saveGap(db, g) {
  return db.prepare(`INSERT INTO gaps (site, day, since, until, hits, visitors, note) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                     ON CONFLICT(site, day, since) DO UPDATE SET until = excluded.until, hits = excluded.hits, visitors = excluded.visitors, note = excluded.note`)
    .bind(g.site, g.day, g.since, g.until, g.hits, g.visitors, g.note);
}

/* A site's gaps in a range of days, by their primary key. */
export function gapsIn(db, { site, from, to }) {
  return db.prepare('SELECT day, since, until, hits, visitors, note FROM gaps WHERE site = ?1 AND day BETWEEN ?2 AND ?3 ORDER BY day, since').bind(site, from, to);
}
