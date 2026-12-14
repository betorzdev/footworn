/* The dashboard's reads. Every answer is a count per day or per value of one dimension (what the
   AEPD's guide calls "por página y agregadas diariamente"), with one exception, `visits`: today's
   visits one by one, rounded so that a row is not a fingerprint (docs/privacy.md). */

import { hostsOf } from './collect.js';
import { offsetAt, dayOf, dayStart, fromWall, hourOf, HOUR_SQL } from './clock.js';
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
/* What a read that names an event adds, so SQLite can use the (site, event, day) index: it leaves
   `screen` out, to write a row less for each (migrations/0009_event_index.sql). `event IS NULL`
   needs nothing more. A `screen` is read through (site, day). */
const NAMED = "event <> 'screen'";
/* A view: a `screen` event whose `view` is text (one that is not text is no view). */
const VIEW = "event = 'screen' AND json_type(props, '$.view') = 'text'";
/* A crossing: an event (no view) whose `to` is the id of another of the sites, whatever it is
   called. `?1` is the site. */
const TO = "json_type(props, '$.to') = 'text' AND json_extract(props, '$.to') IN (SELECT id FROM sites WHERE id <> ?1)";
/* Every other event of the site's own: a workshop. A `screen` with no props is an event, not a view. */
const OTHER = `${USER} AND NOT COALESCE(${VIEW}, 0) AND NOT COALESCE(${TO}, 0)`;

/* What src/rollup.js counts per closed day into `day_counts`, each kind with the rows it counts
   (bound to the site, `?1`, and a range of days, `?2` to `?3`): what the village draws of its
   7 days (`page`, `ref`, `view`, `other`), and what the ledger lists of its range (all but
   `view` and `other`; its totals are the sums of `page`, `used` and `event`). */
const PV = 'event IS NULL';
const own = d => ({ value: d, where: `${PV} AND ${d} IS NOT NULL` });
export const KINDS = {
  page: { value: 'path', where: PV },
  used: { value: 'path', where: `event = '$engaged' AND ${NAMED}` },   // `=`: through the (site, event, day) index
  ref: own('ref'), browser: own('browser'), os: own('os'), device: own('device'), country: own('country'), lang: own('lang'),
  width: { value: '(width / 100) * 100', where: `${PV} AND width IS NOT NULL` },
  hour: { value: HOUR_SQL, where: PV },
  event: { value: '+event', where: USER },     // every event of the site's own, by name; `+`: off the (site, event, day) index, as USER says
  view: { value: "json_extract(props, '$.view')", where: VIEW },
  other: { value: '+event', where: OTHER },    // the village's workshops: no view, no crossing
};
const list = kinds => kinds.map(k => `'${k}'`).join(', ');
const LEDGER = Object.keys(KINDS).filter(k => k !== 'view' && k !== 'other');
/* The last day src/rollup.js has counted, in `meta`. */
export const SUMMED = 'summed';

/* The "used" rate counts only pageviews since the tracker first sent `$engaged` for this site:
   `loads`. Older pageviews could never have one, and would dilute the rate. Returns that day; a
   site that never sent one has no loads, and so no rate. */
async function engagedSince(db, site) {
  const first = await db.prepare(`SELECT MIN(day) AS day FROM hits WHERE site = ?1 AND event = '$engaged' AND ${NAMED}`).bind(site).first();
  return first && /^\d{4}-\d{2}-\d{2}$/.test(first.day) ? first.day : '9999-12-31';
}

const DAY_MS = 86400000;
const addDays = (iso, n) => new Date(Date.parse(iso) + n * DAY_MS).toISOString().slice(0, 10);
const realDay = iso => { const t = Date.parse(iso); return !isNaN(t) && new Date(t).toISOString().slice(0, 10) === iso; };   // no 31st of February

/* The days of [from, to] that `day_counts` answers for, up to `closed`, and the rest, from `raw`,
   which only `hits` has: today, and any closed day not summed yet (src/rollup.js). Never today
   from the summary, whatever `meta` says. */
async function split(db, from, to, now) {
  const yesterday = addDays(dayOf(Math.floor(now / 1000)), -1), summed = await summedUpTo(db);
  let closed = summed && summed < yesterday ? summed : summed && yesterday;
  if (closed && closed > to) closed = to;
  return closed && closed >= from ? { closed, raw: addDays(closed, 1) } : { closed: null, raw: from };
}

/* Totals, by day, each dimension's top values (pages with how many of their loads were used),
   the events, the gaps (the times the counter was down, src/gaps.js), and three profiles the dashboard
   draws as columns: hour of the day (Madrid's, as the days), weekday (0 is Sunday) and screen
   width in 100 px buckets. `previous` is the same totals for the period of the same length just
   before, for the change under each total.

   D1 bills every row a query reads, and once more each row it sorts or groups. So the closed
   days come from `day_counts`, and the days it has not (today) are read from `hits` once, row
   by row, and counted here, whatever the number of dimensions. */
export async function stats(db, { site, from, to, now = Date.now() }) {
  const len = Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS) + 1;
  const previous = { from: addDays(from, -len), to: addDays(from, -1) };
  const [since, { closed, raw }] = await Promise.all([engagedSince(db, site), split(db, previous.from, to, now)]);
  const q = (sql, ...days) => db.prepare(sql).bind(site, ...days);
  const rows = await db.batch([
    gapsIn(db, { site, from, to }),
    ...(raw <= to ? [
      q(`SELECT day, ts, path, ref, browser, os, device, country, lang, width, first FROM hits
         WHERE site = ?1 AND day BETWEEN ?2 AND ?3 AND event IS NULL`, raw, to),
      q(`SELECT day, path, event, ${ENGAGED} AS engaged FROM hits
         WHERE site = ?1 AND day BETWEEN ?2 AND ?3 AND +event IS NOT NULL`, raw, to),
    ] : []),
    ...(closed ? [
      q(`SELECT kind, day, SUM(hits) AS hits, SUM(visitors) AS visitors FROM day_counts
         WHERE site = ?1 AND kind IN ('page', 'used', 'event') AND day BETWEEN ?2 AND ?3 GROUP BY kind, day`, previous.from, closed),
    ] : []),
    ...(closed && closed >= from ? [
      q(`SELECT kind, value, SUM(hits) AS hits, SUM(visitors) AS visitors, SUM(CASE WHEN day >= ?4 THEN hits ELSE 0 END) AS loads FROM day_counts
         WHERE site = ?1 AND kind IN (${list(LEDGER)}) AND day BETWEEN ?2 AND ?3 GROUP BY kind, value`, from, closed, since),
    ] : []),
  ]);
  const res = rows.map(r => r.results || []);
  const gaps = res.shift(), [views, events] = raw <= to ? res.splice(0, 2) : [[], []];
  const [byDay = [], byValue = []] = closed ? res : [];

  /* Everything in two tables, filled from both: per day, and per value of each kind. */
  const days = new Map(), kinds = {};
  for (const k of LEDGER) kinds[k] = new Map();
  const dayRow = d => days.get(d) || days.set(d, { day: d, hits: 0, visitors: 0, events: 0, engaged: 0 }).get(d);
  const count = (kind, value, hits, visitors = 0, loads = 0) => {
    const m = kinds[kind], r = m.get(value) || m.set(value, { value, hits: 0, visitors: 0, loads: 0 }).get(value);
    r.hits += hits; r.visitors += visitors; r.loads += loads;
  };
  for (const r of byDay) {
    const d = dayRow(r.day);
    if (r.kind === 'page') { d.hits += r.hits; d.visitors += r.visitors; } else d[r.kind === 'used' ? 'engaged' : 'events'] += r.hits;
  }
  for (const r of byValue) count(r.kind, r.value, r.hits, r.visitors, r.loads);
  for (const h of views) {
    const d = dayRow(h.day), first = h.first ? 1 : 0;
    d.hits++; d.visitors += first;
    if (h.day < from) continue;   // the period before: only its totals are shown
    count('page', h.path, 1, first, h.day >= since ? 1 : 0);
    for (const k of DIMS) if (k !== 'path' && h[k] != null) count(k, h[k], 1, first);
    if (h.width != null) count('width', String(Math.floor(h.width / 100) * 100), 1);
    count('hour', String(hourOf(h.ts)), 1);
  }
  for (const h of events) {
    dayRow(h.day)[h.engaged ? 'engaged' : 'events']++;
    if (h.day >= from) count(h.engaged ? 'used' : 'event', h.engaged ? h.path : h.event, 1);
  }

  const totals = (a, b) => {
    const t = { hits: 0, visitors: 0, events: 0, loads: 0, engaged: 0 };
    for (const d of days.values()) if (d.day >= a && d.day <= b) {
      t.hits += d.hits; t.visitors += d.visitors; t.events += d.events; t.engaged += d.engaged; t.loads += d.day >= since ? d.hits : 0;
    }
    return t;
  };
  const busiest = k => [...kinds[k].values()].sort((a, b) => b.hits - a.hits || order(a.value, b.value)).slice(0, TOP);
  const profile = (k, name) => [...kinds[k].values()].map(r => ({ [name]: Number(r.value), hits: r.hits })).sort((a, b) => a[name] - b[name]);
  const out = { site, from, to, totals: totals(from, to), days: [...days.values()].filter(d => d.day >= from).sort((a, b) => order(a.day, b.day)) };
  for (const d of DIMS) out[d] = d === 'path'
    ? busiest('page').map(r => ({ ...r, engaged: (kinds.used.get(r.value) || { hits: 0 }).hits }))
    : busiest(d).map(({ value, hits, visitors }) => ({ value, hits, visitors }));
  out.events = busiest('event').map(({ value, hits }) => ({ value, hits }));
  out.hours = profile('hour', 'hour');
  const week = new Map();
  for (const d of out.days) if (d.hits) add(week, new Date(Date.parse(d.day)).getUTCDay(), d.hits);
  out.weekdays = [...week].map(([weekday, hits]) => ({ weekday, hits })).sort((a, b) => a.weekday - b.weekday);
  out.widths = profile('width', 'bucket');
  out.previous = { ...previous, ...totals(previous.from, previous.to) };
  out.gaps = gaps;   // the times the counter was down in the range (src/gaps.js): beside the days, never in them
  return out;
}

/* One event: by day, by page, and each property's values. Read once, and counted here: `screen`
   has no index of its own, so each query about it reads every hit of the range. */
export async function eventStats(db, { site, name, from, to }) {
  const r = await db.prepare(`SELECT day, path, props, COUNT(*) AS hits FROM hits
       WHERE site = ?1 AND event = ?2 AND day BETWEEN ?3 AND ?4${name === 'screen' ? '' : ` AND ${NAMED}`} GROUP BY day, path, props`).bind(site, name, from, to).all();
  const days = new Map(), paths = new Map(), keys = new Map();
  let hits = 0;
  for (const row of r.results || []) {
    hits += row.hits; add(days, row.day, row.hits); add(paths, row.path, row.hits);
    for (const [k, v] of Object.entries(row.props ? JSON.parse(row.props) : {})) add(keys.get(k) || keys.set(k, new Map()).get(k), v, row.hits);
  }
  const list = m => [...m].map(([value, n]) => ({ value, hits: n })).sort((a, b) => b.hits - a.hits || order(a.value, b.value));
  const props = {};
  for (const k of [...keys.keys()].sort(order)) props[k] = list(keys.get(k));
  return { site, name, from, to, totals: { hits }, days: [...days].map(([day, n]) => ({ day, hits: n })).sort((a, b) => order(a.day, b.day)), paths: list(paths).slice(0, TOP), props };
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

   What it reads, as D1 bills it by the row: the 7 days' closed days from `day_counts`
   (src/rollup.js, a few rows per page, referrer, view and event name), today's hits once and
   yesterday's pageviews once, both counted here: a GROUP BY would bill them again.
   A closed day not summed yet (a night the cron missed, the first one after the deploy) is read
   from `hits` with today, to the same counts (but for a link to a site added or removed since
   its day was summed: src/rollup.js).

   `last` is the id of the newest hit counted. Asked again with `since`, that id, the answer is
   only what came after it, of today: the same shape, every count to be added to the ones of the
   answer before (public/tally.js), and no `yesterday` unless `before` asks for it again. So a
   dashboard that comes back reads the hits it missed, not the whole day. */
export async function scene(db, { site, day, since, before, now = Date.now() }) {
  const secs = Math.floor(now / 1000), current = dayOf(secs), past = !!day && realDay(day) && day < current;   // a day that is no date is today
  const today = past ? day : current, from = addDays(today, -6), yesterday = addDays(today, -1);
  const more = !past && Number.isSafeInteger(since) && since >= 0;   // only what came after `since`
  const [engaged, { closed, raw }] = await Promise.all([engagedSince(db, site), more ? { closed: null, raw: today } : split(db, from, yesterday, now)]);
  /* yesterday's last second, or this time of day yesterday on the wall clock (a day can be 23 or 25 hours long) */
  const until = past ? dayStart(today) - 1 : sameTimeYesterday(secs, today);
  const asksBefore = !more || !!before;
  /* one row per hit of [raw, today], told apart here, counted below: what each list counts */
  const statements = [db.prepare(`SELECT id, ts, day, path, ref, first, event IS NULL AS pv, ${USER} AS own, ${ENGAGED} AS engaged,
                CASE WHEN ${VIEW} THEN json_extract(props, '$.view') END AS view,
                CASE WHEN ${USER} AND NOT COALESCE(${VIEW}, 0) THEN event END AS act,
                CASE WHEN ${USER} AND json_type(props, '$.to') = 'text' THEN json_extract(props, '$.to') END AS "to"
                FROM hits WHERE site = ?1 AND ${more ? 'day = ?2 AND id > ?3' : 'day BETWEEN ?2 AND ?3'}`).bind(site, raw, more ? since : today)];
  statements.push(db.prepare('SELECT id FROM sites WHERE id <> ?1').bind(site));
  if (asksBefore) statements.push(db.prepare(`SELECT ts, path, first FROM hits WHERE site = ?1 AND day = ?2 AND event IS NULL`).bind(site, yesterday));
  if (closed) statements.push(db.prepare(`SELECT kind, value, hits FROM day_counts
                WHERE site = ?1 AND kind IN ('page', 'ref', 'view', 'other') AND day BETWEEN ?2 AND ?3`).bind(site, from, closed));
  const res = (await db.batch(statements)).map(r => r.results || []);
  const hits = res.shift(), sisters = new Set(res.shift().map(s => s.id)), dayBefore = asksBefore ? res.shift() : [], summary = closed ? res.shift() : [];

  const week = { page: new Map(), ref: new Map(), view: new Map(), other: new Map() };
  const t = { hits: 0, visitors: 0, events: 0, viewsTotal: 0, loads: 0, engaged: 0 };
  const pages = new Map(), refs = new Map(), views = new Map(), viewPages = new Map(), byEvent = new Map(), eventPages = new Map(), crossings = new Map();
  const hours = Array.from({ length: 24 }, (_, hour) => ({ hour, today: 0, yesterday: 0 }));
  let last = more ? since : 0;
  for (const s of summary) add(week[s.kind], s.value, s.hits);
  for (const h of hits) {
    if (h.id > last) last = h.id;
    /* an event that is no view: a crossing (TO) or a workshop (OTHER), told apart here: asking for
       the sites inside the query is billed again on every event */
    const to = h.act != null && sisters.has(h.to) ? h.to : null, other = to == null ? h.act : null;
    if (h.pv) { add(week.page, h.path); if (h.ref != null) add(week.ref, h.ref); }
    if (h.view != null) add(week.view, h.view);
    if (other != null) add(week.other, other);
    if (h.day !== today) continue;
    const load = h.pv && h.day >= engaged ? 1 : 0;
    t.hits += h.pv ? 1 : 0; t.visitors += h.first ? 1 : 0; t.events += h.own ? 1 : 0; t.viewsTotal += h.view != null ? 1 : 0;
    t.loads += load; t.engaged += h.engaged ? 1 : 0;
    const p = pages.get(h.path) || pages.set(h.path, { path: h.path, hits: 0, loads: 0, engaged: 0, events: 0 }).get(h.path);
    p.hits += h.pv ? 1 : 0; p.loads += load; p.engaged += h.engaged ? 1 : 0; p.events += h.own ? 1 : 0;
    if (h.pv) { add(refs, h.ref); hours[hourOf(h.ts)].today++; }
    if (h.view != null) { add(views, h.view); add(viewPages, JSON.stringify([h.path, h.view])); }
    if (other != null) { add(byEvent, other); add(eventPages, JSON.stringify([h.path, other])); }
    if (to != null) add(crossings, to);
  }
  /* yesterday: its hours whole, its visitors and pages up to this time of day */
  const beforePages = new Map();
  let beforeVisitors = 0;
  for (const h of dayBefore) {
    hours[hourOf(h.ts)].yesterday++;
    if (h.ts <= until) { add(beforePages, h.path); beforeVisitors += h.first ? 1 : 0; }
  }
  const sum = m => { let n = 0; for (const v of m.values()) n += v; return n; };
  return {
    site, day: today, now: secs, past, last,
    pages: top(week.page, 'value'), refs: top(week.ref, 'value'), views: top(week.view, 'value'),
    events: top(week.other, 'value').sort((a, b) => order(a.value, b.value)),   // the busiest 200, by name: a workshop never trades places with another
    today: { ...t,
      /* an answer to add to another keeps a page with nothing but a used load */
      pages: [...pages.values()].filter(p => more || p.hits > 0 || p.events > 0).sort((a, b) => b.hits - a.hits || order(a.path, b.path)).slice(0, SCENE),
      refs: top(refs, 'ref'), views: top(views, 'view'), viewPages: top(viewPages, ['path', 'view']),
      byEvent: top(byEvent, 'event'), eventPages: top(eventPages, ['path', 'event']), crossings: top(crossings, 'to') },
    ...(asksBefore ? { yesterday: { visitors: beforeVisitors, pages: top(beforePages, 'path') } } : {}),
    hours,
    week: { hits: sum(week.page), views: sum(week.view) },
  };
}

/* The last day src/rollup.js has summed, or null. */
async function summedUpTo(db) {
  const r = await db.prepare('SELECT value FROM meta WHERE key = ?1').bind(SUMMED).first();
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

/* Visitors and pageviews day by day: the bars of the dashboard's history strip. A day with no
   pageview has no row. With them, the times the counter was down in those days (`gaps`,
   src/gaps.js): what they missed, estimated, to show beside the day's counts, never in them. */
export async function days(db, { site, from, to, now = Date.now() }) {
  const { closed, raw } = await split(db, from, to, now);
  const [g, ...counts] = await db.batch([
    gapsIn(db, { site, from, to }),
    ...(closed ? [db.prepare(`SELECT day, SUM(visitors) AS visitors, SUM(hits) AS hits FROM day_counts
                WHERE site = ?1 AND kind = 'page' AND day BETWEEN ?2 AND ?3 GROUP BY day ORDER BY day`).bind(site, from, closed)] : []),
    ...(raw <= to ? [db.prepare(`SELECT day, SUM(first) AS visitors, COUNT(*) AS hits FROM hits
                WHERE site = ?1 AND day BETWEEN ?2 AND ?3 AND event IS NULL GROUP BY day ORDER BY day`).bind(site, raw, to)] : []),
  ]);
  return { site, from, to, days: counts.flatMap(r => r.results || []), gaps: g.results || [] };
}

/* Today's visits, newest first: the one list the API gives. Rounded on the way out, so a row does
   not single anyone out: the minute, not the second; the device class, not the width; browser and
   system families; no id, so nothing joins two rows into a journey (which is why `$engaged`,
   seconds after its own pageview, is left out). Today only (Madrid's): at
   midnight the list empties, as the snowfield does.
   By `id`, the order they were written in, which the (site, day) index already keeps: D1 reads
   the rows it gives and stops, where an order by `ts` read and sorted the whole day. `last` is
   the newest one's id, and `since`, a `last` given back, asks only for what came after it. */
const VISITS = 2000;
export async function visits(db, { site, since, now = Date.now() }) {
  const today = dayOf(Math.floor(now / 1000)), after = Number.isSafeInteger(since) && since > 0 ? since : 0;
  const r = await db.prepare(`SELECT id, ts, path, ref, device, browser, os, lang, country, first, event, props
                              FROM hits WHERE site = ?1 AND day = ?2 AND id > ?3 AND (event IS NULL OR ${USER})
                              ORDER BY id DESC LIMIT ${VISITS}`).bind(site, today, after).all();
  const rows = r.results || [];
  return {
    site, day: today, now: Math.floor(now / 1000), last: rows.length ? rows[0].id : after,
    /* the newest first by the clock too; two hits of one second: the later written first */
    visits: rows.sort((a, b) => b.ts - a.ts || b.id - a.id).map(({ id, ts, ...v }) => {
      let props = null;
      if (v.props) { try { props = JSON.parse(v.props); } catch (e) { props = null; } }
      return { minute: Math.floor(ts / 60) * 60, ...v, first: v.first ? 1 : 0, props };
    }),
  };
}
