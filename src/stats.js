/* The dashboard's reads. Every answer is a count per day or per value of one dimension (what the
   AEPD's guide calls "por página y agregadas diariamente"), with one exception, `visits`: today's
   visits one by one, rounded so that a row is not a fingerprint (docs/privacy.md). */

import { hostsOf } from './collect.js';
import { offsetAt, dayOf, dayStart, fromWall, HOUR_SQL } from './clock.js';
import { gapsIn } from './gaps.js';

const TOP = 30;
const SCENE = 200;   // the village draws every page, referrer, view and event, of the week and of today: each list is cut here for safety

/* The sites, each with its allowed origins and its look: the kit its village is built in (null:
   alpine), its colour (`tint`, 1..8; null: by its place in the list), how the kit's palette is
   turned (`hue`, `shade`; null: as it is), the pieces set apart from its kit (`pieces`; null:
   none) and whether it has an icon. `hosts`: its origins' hosts as the referrer filter reads them
   (`hostsOf`), so the dashboard knows a referrer that is another of the sites. */
export async function sites(db) {
  let r;
  try { r = await db.prepare('SELECT id, name, origins, style, tint, hue, shade, pieces, icon IS NOT NULL AS icon FROM sites ORDER BY name').all(); }
  catch (e) {
    /* a Worker deployed before `npm run migrate`: the sites still list, with the look they had */
    if (!/no such column/i.test(String(e && e.message))) throw e;
    r = await db.prepare('SELECT id, name, origins, style, icon IS NOT NULL AS icon FROM sites ORDER BY name').all();
  }
  return (r.results || []).map(s => ({ id: s.id, name: s.name, origins: String(s.origins || '').split(/\s+/).filter(Boolean), hosts: hostsOf(s.origins),
    style: s.style || null, tint: s.tint || null, hue: s.hue || null, shade: s.shade || null, pieces: parsePieces(s.pieces), icon: !!s.icon }));
}

/* The pieces as kept (src/sites.js wrote them): an object, or null. */
function parsePieces(s) { try { const p = s ? JSON.parse(s) : null; return p && typeof p === 'object' && !Array.isArray(p) ? p : null; } catch (e) { return null; } }

/* A site's icon as kept (`npm run site:icon`): { bytes, type }, or null. */
export async function icon(db, site) {
  const r = await db.prepare('SELECT icon, icon_type FROM sites WHERE id = ?').bind(site).first();
  if (!r || !r.icon || !r.icon_type) return null;
  return { bytes: new Uint8Array(r.icon), type: r.icon_type };
}

const DIMS = ['path', 'ref', 'browser', 'os', 'device', 'country', 'lang'];

/* The site's own events, and the tracker's `$engaged` (a load where the page was used, not just
   opened: src/collect.js). `$engaged` is never an event on the dashboard, only the "used" rate.
   `+event`: the unary plus keeps SQLite off the (site, event, day) index, here and in every
   `GROUP BY +event`: a range on `event` there, or its order, reads every event the site ever
   had, whatever the days asked (test/plans.test.js). */
const USER = "(+event IS NOT NULL AND event NOT LIKE '$%')";
const ENGAGED = "(event IS '$engaged')";  // IS, not =: 0 on a pageview, never NULL
/* A view: a `screen` event whose `view` is text (one that is not text is no view). */
const VIEW = "event = 'screen' AND json_type(props, '$.view') = 'text'";
/* A crossing: an event (no view) whose `to` is the id of another of the sites, whatever it is
   called. `?1` is the site. */
const TO = "json_type(props, '$.to') = 'text' AND json_extract(props, '$.to') IN (SELECT id FROM sites WHERE id <> ?1)";
const CROSS = `${USER} AND NOT COALESCE(${VIEW}, 0) AND ${TO}`;
/* Every other event of the site's own: a workshop. A `screen` with no props is an event, not a view. */
const OTHER = `${USER} AND NOT COALESCE(${VIEW}, 0) AND NOT COALESCE(${TO}, 0)`;

/* What src/rollup.js counts per closed day, each kind with the rows it counts (bound to the site,
   `?1`, and a range of days, `?2` to `?3`): what the village draws of its 7 days. */
export const KINDS = {
  page: { value: 'path', where: 'event IS NULL' },
  ref: { value: 'ref', where: 'event IS NULL AND ref IS NOT NULL' },
  view: { value: "json_extract(props, '$.view')", where: VIEW },
  event: { value: '+event', where: OTHER },   // `+`: off the (site, event, day) index, as USER says
};
/* The last day src/rollup.js has counted, in `meta`. */
export const ROLLED = 'rolled';

/* The "used" rate counts only pageviews since the tracker first sent `$engaged` for this site:
   `loads`. Older pageviews could never have one, and would dilute the rate. Returns the SQL
   expression; a site that never sent one has no loads, and so no rate. */
async function loadsSince(db, site) {
  const first = await db.prepare(`SELECT MIN(day) AS day FROM hits WHERE site = ?1 AND event = '$engaged'`).bind(site).first();
  const since = first && /^\d{4}-\d{2}-\d{2}$/.test(first.day) ? first.day : '9999-12-31';  // spliced into SQL: a day or nothing
  return `(event IS NULL AND day >= '${since}')`;
}

const DAY_MS = 86400000;
const addDays = (iso, n) => new Date(Date.parse(iso) + n * DAY_MS).toISOString().slice(0, 10);
const realDay = iso => { const t = Date.parse(iso); return !isNaN(t) && new Date(t).toISOString().slice(0, 10) === iso; };   // no 31st of February

/* Totals, by day, each dimension's top values (pages with how many of their loads were used),
   the events, the gaps (the times the counter was down, src/gaps.js), and three profiles the dashboard
   draws as columns: hour of the day (Madrid's, as the days), weekday (SQLite's %w, 0 is
   Sunday) and screen width in 100 px buckets. `previous` is the same totals for the period of
   the same length just before, for the change under each total. */
export async function stats(db, { site, from, to }) {
  const LOADS = await loadsSince(db, site);
  const where = 'site = ?1 AND day BETWEEN ?2 AND ?3';
  const q = sql => db.prepare(sql).bind(site, from, to);
  const dim = d => d === 'path'
    ? q(`SELECT path AS value, SUM(event IS NULL) AS hits, SUM(first) AS visitors, SUM(${LOADS}) AS loads, SUM(${ENGAGED}) AS engaged FROM hits
         WHERE ${where} AND (event IS NULL OR ${ENGAGED})
         GROUP BY path HAVING hits > 0 ORDER BY hits DESC LIMIT ${TOP}`)
    : q(`SELECT ${d} AS value, COUNT(*) AS hits, SUM(first) AS visitors FROM hits
                      WHERE ${where} AND event IS NULL AND ${d} IS NOT NULL
                      GROUP BY ${d} ORDER BY hits DESC LIMIT ${TOP}`);
  const pages = `SELECT COUNT(*) AS hits, SUM(first) AS visitors, SUM(${LOADS}) AS loads FROM hits WHERE ${where} AND event IS NULL`;
  const events = `SELECT SUM(${USER}) AS events, SUM(${ENGAGED}) AS engaged FROM hits WHERE ${where} AND +event IS NOT NULL`;
  const len = Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS) + 1;
  const previous = { from: addDays(from, -len), to: addDays(from, -1) };
  const pq = sql => db.prepare(sql).bind(site, previous.from, previous.to);
  const rows = await db.batch([
    q(pages),
    q(events),
    q(`SELECT day, SUM(event IS NULL) AS hits, SUM(first) AS visitors, SUM(${USER}) AS events, SUM(${ENGAGED}) AS engaged
       FROM hits WHERE ${where} GROUP BY day ORDER BY day`),
    ...DIMS.map(dim),
    q(`SELECT event AS value, COUNT(*) AS hits FROM hits
       WHERE ${where} AND ${USER} GROUP BY +event ORDER BY hits DESC LIMIT ${TOP}`),
    q(`SELECT ${HOUR_SQL} AS hour, COUNT(*) AS hits FROM hits
       WHERE ${where} AND event IS NULL GROUP BY hour ORDER BY hour`),
    q(`SELECT CAST(strftime('%w', day) AS INTEGER) AS weekday, COUNT(*) AS hits FROM hits
       WHERE ${where} AND event IS NULL GROUP BY weekday ORDER BY weekday`),
    q(`SELECT (width / 100) * 100 AS bucket, COUNT(*) AS hits FROM hits
       WHERE ${where} AND event IS NULL AND width IS NOT NULL GROUP BY bucket ORDER BY bucket`),
    pq(pages),
    pq(events),
    gapsIn(db, { site, from, to }),
  ]);
  const res = rows.map(r => r.results || []);
  const totals = (p, e) => ({ hits: p[0].hits || 0, visitors: p[0].visitors || 0, events: e[0].events || 0, loads: p[0].loads || 0, engaged: e[0].engaged || 0 });
  const out = { site, from, to, totals: totals(res[0], res[1]), days: res[2] };
  DIMS.forEach((d, i) => { out[d] = res[3 + i]; });
  let i = 3 + DIMS.length;
  out.events = res[i++];
  out.hours = res[i++];
  out.weekdays = res[i++];
  out.widths = res[i++];
  out.previous = { ...previous, ...totals(res[i], res[i + 1]) };
  out.gaps = res[i + 2];   // the times the counter was down in the range (src/gaps.js): beside the days, never in them
  return out;
}

/* One event: by day, by page, and each property's values. */
export async function eventStats(db, { site, name, from, to }) {
  const where = 'site = ?1 AND event = ?2 AND day BETWEEN ?3 AND ?4';
  const q = sql => db.prepare(sql).bind(site, name, from, to);
  const rows = await db.batch([
    q(`SELECT COUNT(*) AS hits FROM hits WHERE ${where}`),
    q(`SELECT day, COUNT(*) AS hits FROM hits WHERE ${where} GROUP BY day ORDER BY day`),
    q(`SELECT path AS value, COUNT(*) AS hits FROM hits WHERE ${where} GROUP BY path ORDER BY hits DESC LIMIT ${TOP}`),
    q(`SELECT je.key AS key, je.value AS value, COUNT(*) AS hits FROM hits, json_each(hits.props) AS je
       WHERE ${where} GROUP BY je.key, je.value ORDER BY je.key, hits DESC`),
  ]);
  const res = rows.map(r => r.results || []);
  const props = {};
  for (const r of res[3]) (props[r.key] = props[r.key] || []).push({ value: r.value, hits: r.hits });
  return { site, name, from, to, totals: res[0][0], days: res[1], paths: res[2], props };
}

/* What the village draws for one site, all of it counts:
   - `pages`, `refs`: every page of the last 7 days (its houses, in a fixed order: the busiest
     first) and every referrer (its gates, plus direct), each list cut at 200;
   - `views`: every view opened inside a page in the last 7 days (a `screen` event with a
     `view`), the stalls of its market, in a fixed order, cut at 200;
   - `events`: every other event of the 7 days (one of the site's own that is no view and no
     crossing), its workshops, by name, cut at 200;
   - `today`: totals (`viewsTotal` is every view opened: they are events too, and inside `events`), and per page its pageviews, `loads` and used loads (`engaged`, the used
     rate is engaged / loads, as in `stats`) and events, pageviews per referrer, `views`: how
     many times each view was opened, and `viewPages`: from which pages (the top 200 pairs, for
     the stall's tooltip; the counts are the ones in `views`), and the same for the other
     events: `byEvent` and `eventPages`; `crossings`: today's events whose `to` is the id of
     another of the sites (a click on a link to it), per site they go to, for the arch between
     the two quarters (inside `events` too);
   - `yesterday`: visitors yesterday up to this time of day, for the change on the sign, and
     the pageviews of each page up to then (`pages`, cut at 200), for the mark on its house;
   - `hours`: pageviews by Madrid hour, today and yesterday, for the day's rhythm;
   - `week`: the pageviews (`hits`) and views opened (`views`) of the 7 days, uncut: the
     village is as big as they are.
   With a `day` before today (`past` in the answer) it is the village as that day ended: "today"
   is that day, the 7 days are the ones that end on it, and "yesterday" the whole day before.

   What it reads, as D1 bills it by the row: the 7 days' closed days from `daily` (src/rollup.js,
   a few rows per page, referrer, view and event name), and today's hits once, counted here.
   A closed day not summed yet (a night the cron missed, the first one after the deploy) is read
   from `hits` with today, to the same counts (but for a link to a site added or removed since
   its day was summed: src/rollup.js). The pageviews of yesterday and today (the hours, yesterday up to now)
   stay three small reads through the (site, event, day) index. */
export async function scene(db, { site, day, now = Date.now() }) {
  const secs = Math.floor(now / 1000), current = dayOf(secs), past = !!day && realDay(day) && day < current;   // a day that is no date is today
  const today = past ? day : current, from = addDays(today, -6), yesterday = addDays(today, -1);
  const [LOADS, rolled] = await Promise.all([loadsSince(db, site), rolledUpTo(db)]);
  /* the week's closed days the summary holds, [from, summed]; the rest of the week, [raw, today], from `hits` */
  const summed = rolled && rolled < yesterday ? rolled : yesterday;
  const raw = rolled && summed >= from ? addDays(summed, 1) : from;
  /* yesterday's last second, or this time of day yesterday on the wall clock (a day can be 23 or 25 hours long) */
  const until = past ? dayStart(today) - 1 : sameTimeYesterday(secs, today);
  const statements = [
    /* one row per hit of [raw, today], told apart here, counted below: what each list counts */
    db.prepare(`SELECT day, path, ref, first, event IS NULL AS pv, ${USER} AS own, ${LOADS} AS load, ${ENGAGED} AS engaged,
                CASE WHEN ${VIEW} THEN json_extract(props, '$.view') END AS view,
                CASE WHEN ${CROSS} THEN json_extract(props, '$.to') END AS "to",
                CASE WHEN ${OTHER} THEN event END AS other
                FROM hits WHERE site = ?1 AND day BETWEEN ?2 AND ?3`).bind(site, raw, today),
    db.prepare(`SELECT SUM(first) AS visitors FROM hits WHERE site = ?1 AND day = ?2 AND ts <= ?3 AND event IS NULL`).bind(site, yesterday, until),
    db.prepare(`SELECT day, ${HOUR_SQL} AS hour, COUNT(*) AS hits FROM hits
                WHERE site = ?1 AND day IN (?2, ?3) AND event IS NULL GROUP BY day, hour`).bind(site, today, yesterday),
    db.prepare(`SELECT path, COUNT(*) AS hits FROM hits WHERE site = ?1 AND day = ?2 AND ts <= ?3 AND event IS NULL
                GROUP BY path ORDER BY hits DESC, path LIMIT ${SCENE}`).bind(site, yesterday, until),
  ];
  if (raw > from) statements.push(db.prepare(`SELECT kind, value, SUM(hits) AS hits FROM daily WHERE site = ?1 AND day BETWEEN ?2 AND ?3
                GROUP BY kind, value`).bind(site, from, summed));
  const res = (await db.batch(statements)).map(r => r.results || []);
  const [hits, before, byHour, beforePages, summary = []] = res;

  const week = { page: new Map(), ref: new Map(), view: new Map(), event: new Map() };
  const t = { hits: 0, visitors: 0, events: 0, viewsTotal: 0, loads: 0, engaged: 0 };
  const pages = new Map(), refs = new Map(), views = new Map(), viewPages = new Map(), byEvent = new Map(), eventPages = new Map(), crossings = new Map();
  for (const s of summary) if (week[s.kind]) add(week[s.kind], s.value, s.hits);
  for (const h of hits) {
    if (h.pv) { add(week.page, h.path); if (h.ref != null) add(week.ref, h.ref); }
    if (h.view != null) add(week.view, h.view);
    if (h.other != null) add(week.event, h.other);
    if (h.day !== today) continue;
    t.hits += h.pv ? 1 : 0; t.visitors += h.first ? 1 : 0; t.events += h.own ? 1 : 0; t.viewsTotal += h.view != null ? 1 : 0;
    t.loads += h.load ? 1 : 0; t.engaged += h.engaged ? 1 : 0;
    const p = pages.get(h.path) || pages.set(h.path, { path: h.path, hits: 0, loads: 0, engaged: 0, events: 0 }).get(h.path);
    p.hits += h.pv ? 1 : 0; p.loads += h.load ? 1 : 0; p.engaged += h.engaged ? 1 : 0; p.events += h.own ? 1 : 0;
    if (h.pv) add(refs, h.ref);
    if (h.view != null) { add(views, h.view); add(viewPages, JSON.stringify([h.path, h.view])); }
    if (h.other != null) { add(byEvent, h.other); add(eventPages, JSON.stringify([h.path, h.other])); }
    if (h.to != null) add(crossings, h.to);
  }
  const sum = m => { let n = 0; for (const v of m.values()) n += v; return n; };
  const hours = Array.from({ length: 24 }, (_, hour) => ({ hour, today: 0, yesterday: 0 }));
  for (const r of byHour) if (r.hour >= 0 && r.hour < 24) hours[r.hour][r.day === today ? 'today' : 'yesterday'] = r.hits;
  return {
    site, day: today, now: secs, past,
    pages: top(week.page, 'value'), refs: top(week.ref, 'value'), views: top(week.view, 'value'),
    events: top(week.event, 'value').sort((a, b) => order(a.value, b.value)),   // the busiest 200, by name: a workshop never trades places with another
    today: { ...t,
      pages: [...pages.values()].filter(p => p.hits > 0 || p.events > 0).sort((a, b) => b.hits - a.hits || order(a.path, b.path)).slice(0, SCENE),
      refs: top(refs, 'ref'), views: top(views, 'view'), viewPages: top(viewPages, ['path', 'view']),
      byEvent: top(byEvent, 'event'), eventPages: top(eventPages, ['path', 'event']), crossings: top(crossings, 'to') },
    yesterday: { visitors: (before[0] && before[0].visitors) || 0, pages: beforePages },
    hours,
    week: { hits: sum(week.page), views: sum(week.view) },
  };
}

/* The last day src/rollup.js has summed, or null. */
async function rolledUpTo(db) {
  const r = await db.prepare('SELECT value FROM meta WHERE key = ?1').bind(ROLLED).first();
  return r && /^\d{4}-\d{2}-\d{2}$/.test(r.value) ? r.value : null;
}

/* Counting by key: a list of the counts, the busiest first, ties by the key (a missing one, the
   direct referrer, first; then by UTF-16 unit, as SQLite's byte order but for characters past
   U+FFFF against U+E000-U+FFFF), cut at 200. A key
   of two parts (a page and a view) is kept as JSON, whatever either part holds. */
function add(map, key, n = 1) { map.set(key, (map.get(key) || 0) + n); }
const order = (a, b) => (a === b ? 0 : a == null ? -1 : b == null ? 1 : a < b ? -1 : 1);
function top(map, names) {
  const keys = typeof names === 'string' ? [names] : names;
  const rows = [...map].map(([k, hits]) => {
    const parts = keys.length > 1 ? JSON.parse(k) : [k], row = {};
    keys.forEach((name, i) => { row[name] = parts[i]; });
    row.hits = hits;
    return row;
  });
  return rows.sort((a, b) => b.hits - a.hits || keys.reduce((c, k) => c || order(a[k], b[k]), 0)).slice(0, SCENE);
}

/* This time of day yesterday on the wall clock (a day can be 23 or 25 hours long), and never
   past yesterday's last second. */
function sameTimeYesterday(secs, today) { return Math.min(fromWall(secs + offsetAt(secs) - 86400), dayStart(today) - 1); }

/* What the dashboard left open asks for every five minutes instead of the whole scene: what the
   live socket never brings. `$engaged`, so today's loads and used loads, in all and per page;
   and yesterday up to this time of day, which moves with the clock: its visitors and each
   page's pageviews. As `scene` counts them, uncut (each house finds its own), so the totals are
   the sum of the pages. It reads today's pageviews and yesterday's, nothing else. */
export async function used(db, { site, now = Date.now() }) {
  const secs = Math.floor(now / 1000), today = dayOf(secs);
  const LOADS = await loadsSince(db, site);
  const rows = await db.batch([
    db.prepare(`SELECT path, SUM(${LOADS}) AS loads, SUM(${ENGAGED}) AS engaged FROM hits
                WHERE site = ?1 AND day = ?2 AND (event IS NULL OR ${ENGAGED})
                GROUP BY path HAVING loads > 0 OR engaged > 0`).bind(site, today),
    db.prepare(`SELECT path, COUNT(*) AS hits, SUM(first) AS visitors FROM hits WHERE site = ?1 AND day = ?2 AND ts <= ?3 AND event IS NULL
                GROUP BY path`).bind(site, addDays(today, -1), sameTimeYesterday(secs, today)),
  ]);
  const [pages, before] = rows.map(r => r.results || []);
  const sum = (list, k) => list.reduce((n, p) => n + (p[k] || 0), 0);
  return { site, day: today, now: secs, loads: sum(pages, 'loads'), engaged: sum(pages, 'engaged'), pages,
    yesterday: { visitors: sum(before, 'visitors'), pages: before.map(p => ({ path: p.path, hits: p.hits })) } };
}

/* Visitors and pageviews day by day: the bars of the dashboard's history strip. A day with no
   pageview has no row. With them, the times the counter was down in those days (`gaps`,
   src/gaps.js): what they missed, estimated, to show beside the day's counts, never in them. */
export async function days(db, { site, from, to }) {
  const [r, g] = await db.batch([
    db.prepare(`SELECT day, SUM(first) AS visitors, COUNT(*) AS hits FROM hits
                WHERE site = ?1 AND day BETWEEN ?2 AND ?3 AND event IS NULL GROUP BY day ORDER BY day`).bind(site, from, to),
    gapsIn(db, { site, from, to }),
  ]);
  return { site, from, to, days: r.results || [], gaps: g.results || [] };
}

/* Today's visits, newest first: the one list the API gives. Rounded on the way out, so a row does
   not single anyone out: the minute, not the second; the device class, not the width; browser and
   system families; no id, so nothing joins two rows into a journey (which is why `$engaged`,
   seconds after its own pageview, is left out). Today only (Madrid's): at
   midnight the list empties, as the snowfield does. */
export async function visits(db, { site, now = Date.now() }) {
  const today = dayOf(Math.floor(now / 1000));
  const r = await db.prepare(`SELECT (ts / 60) * 60 AS minute, path, ref, device, browser, os, lang, country, first, event, props
                              FROM hits WHERE site = ?1 AND day = ?2 AND (event IS NULL OR ${USER})
                              ORDER BY ts DESC, id DESC LIMIT 2000`).bind(site, today).all();   // two hits of one second: the later written first
  return {
    site, day: today, now: Math.floor(now / 1000),
    visits: (r.results || []).map(v => {
      let props = null;
      if (v.props) { try { props = JSON.parse(v.props); } catch (e) { props = null; } }
      return { ...v, first: v.first ? 1 : 0, props };
    }),
  };
}
