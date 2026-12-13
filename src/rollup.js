/* The closed days, counted once: per site, kind, day and value, the count and its visitors
   (`KINDS` in src/stats.js), into `day_counts` (migrations/0008_day_counts.sql). A closed day
   never changes, so the village and the ledger read these few rows instead of every hit of
   their days again on each load: what a dashboard costs in D1 reads stops growing with the visits.

   The nightly cron runs it at Madrid's midnight; `/api/scene` runs it too when it finds the
   summary behind (the first load after the deploy, a night the cron missed), after answering,
   one run at a time and a month of days at most per run (`rollUp`).
   Each run sums every closed day after the last one summed and sums that last one again, so a
   hit counted in the moment the day turned is not lost; until then, `scene` reads the days not
   summed from `hits`, so its answer is the same either way. Every run is one transaction, and
   running it twice gives the same rows. A link to another site is a crossing, not a workshop,
   as the sites were when its day was summed: a site added later turns only today's links to it
   into crossings, not those of the days before. */

import { KINDS, SUMMED } from './stats.js';
import { dayOf } from './clock.js';

const ALL = Object.keys(KINDS).map(k => `'${k}'`).join(', ');   // the key is (site, kind, day, value): a range of days needs its kinds named
/* Deletes a site's counts of a range of days, or of every day before one. */
export const dropDays = (db, id, from, to) => db.prepare(`DELETE FROM day_counts WHERE site = ?1 AND kind IN (${ALL}) AND day BETWEEN ?2 AND ?3`).bind(id, from, to);
export const dropBefore = (db, id, day) => db.prepare(`DELETE FROM day_counts WHERE site = ?1 AND kind IN (${ALL}) AND day < ?2`).bind(id, day);

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const addDays = (iso, n) => new Date(Date.parse(iso) + n * 86400000).toISOString().slice(0, 10);

/* Is the summary behind today's yesterday? One row read. */
export async function behind(db, now = Date.now()) {
  const r = await db.prepare('SELECT value FROM meta WHERE key = ?1').bind(SUMMED).first();
  return !(r && DAY.test(r.value) && r.value >= addDays(dayOf(Math.floor(now / 1000)), -1));
}

/* Sums the closed days not summed yet, and the last one again, at most MAX_DAYS of them per run
   (a first run, with every day kept to sum, goes on at the next one). One run at a time: it
   takes a turn in `meta` first, and a run that finds it taken (another load, the cron) leaves it
   (a turn not given back, a run that died, lapses after TURN seconds). The last day summed only
   moves forward. Returns the days it summed, [from, to], or null when it summed none. */
export const MAX_DAYS = 31;
const TURN = 300;
const forward = `INSERT INTO meta (key, value) VALUES (?1, ?2)
  ON CONFLICT (key) DO UPDATE SET value = excluded.value WHERE excluded.value > meta.value`;
export async function rollUp(db, now = Date.now()) {
  const secs = Math.floor(now / 1000), yesterday = addDays(dayOf(secs), -1);
  const turn = await db.prepare(`INSERT INTO meta (key, value) VALUES ('rolling', ?1)
    ON CONFLICT (key) DO UPDATE SET value = excluded.value WHERE CAST(meta.value AS INTEGER) < ?2`).bind(String(secs), secs - TURN).run();
  if (!turn || !turn.meta || !turn.meta.changes) return null;
  const done = db.prepare(`DELETE FROM meta WHERE key = 'rolling' AND value = ?1`).bind(String(secs));
  try {
    const sites = (await db.prepare('SELECT id FROM sites').all()).results || [];
    const last = await db.prepare('SELECT value FROM meta WHERE key = ?1').bind(SUMMED).first();
    let from = last && DAY.test(last.value) ? last.value : null;
    if (!from) {   // never summed: from each site's first day, one row each through (site, day)
      const firsts = await db.batch(sites.map(s => db.prepare('SELECT MIN(day) AS day FROM hits WHERE site = ?1').bind(s.id)));
      from = firsts.map(r => ((r.results || [])[0] || {}).day).filter(d => DAY.test(d || '')).sort()[0] || null;
    }
    if (!from || from > yesterday) {   // no closed day with hits: nothing to sum up to yesterday
      await db.batch([db.prepare(forward).bind(SUMMED, yesterday), done]);
      return null;
    }
    const to = addDays(from, MAX_DAYS - 1) < yesterday ? addDays(from, MAX_DAYS - 1) : yesterday;
    const list = [];
    for (const { id } of sites) {
      list.push(dropDays(db, id, from, to));
      for (const [kind, { value, where }] of Object.entries(KINDS)) {
        list.push(db.prepare(`INSERT INTO day_counts (site, kind, day, value, hits, visitors)
          SELECT ?1, '${kind}', day, ${value} AS value, COUNT(*), SUM(first) FROM hits
          WHERE site = ?1 AND day BETWEEN ?2 AND ?3 AND ${where} GROUP BY day, value`).bind(id, from, to));
      }
    }
    list.push(db.prepare(forward).bind(SUMMED, to), done);
    await db.batch(list);
    return { from, to };
  } catch (e) {
    await done.run().catch(() => {});   // the turn back, for the next load or night to try again
    throw e;
  }
}
