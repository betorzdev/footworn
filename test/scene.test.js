import test from 'node:test';
import assert from 'node:assert/strict';
import { scene, stats, days, visits } from '../src/stats.js';
import { rollUp, behind } from '../src/rollup.js';
import { dayStart } from '../src/clock.js';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { d1 } from './d1.js';

/* public/tally.js is a classic script for the dashboard: run here with a window of its own. */
const window = {};
vm.runInNewContext(readFileSync(new URL('../public/tally.js', import.meta.url), 'utf8'), { window, Map, Object, JSON });
const tally = window.FootwornTally;
const plain = o => JSON.parse(JSON.stringify(o));

const NOW = Date.UTC(2026, 9, 5, 12, 0, 30);

/* Two sites and a week of hits for `one`, each list with its odd cases: a `screen` whose `view`
   is no text (a workshop, not a stall), a link to the other site (a crossing), to itself and to
   no site (workshops), `$engaged` (never an event), a day before the week, and `two`'s hits. */
function seeded() {
  const db = d1();
  db.sqlite.exec(`INSERT INTO sites (id, name, origins) VALUES ('one', 'One', 'https://one.example'), ('two', 'Two', 'https://two.example')`);
  const ins = db.sqlite.prepare(`INSERT INTO hits (site, ts, day, path, event, props, ref, browser, os, device, width, country, lang, first)
                                 VALUES (?, ?, ?, ?, ?, ?, ?, 'Firefox', 'Linux', 'desktop', 1280, 'ES', 'es', ?)`);
  const hit = (day, hour, { site = 'one', path = '/', event = null, props = null, ref = null, first = 0 } = {}) =>
    ins.run(site, dayStart(day) + hour * 3600, day, path, event, props == null ? null : JSON.stringify(props), ref, first);
  const view = (day, path, v) => hit(day, 12, { path, event: 'screen', props: { view: v } });
  hit('2026-09-28', 9, { first: 1 }); hit('2026-09-28', 9, { event: 'copy' });   // the day before the week
  hit('2026-09-30', 9, { ref: 'reddit.com', first: 1 }); hit('2026-09-30', 10, { path: '/es/', first: 1 });
  view('2026-09-30', '/', 'map'); view('2026-09-30', '/', 'map');
  hit('2026-09-30', 11, { event: 'copy' }); hit('2026-09-30', 11, { event: 'share', props: { to: 'two' } });
  hit('2026-10-01', 9, { event: '$engaged' }); hit('2026-10-01', 9);   // the first `$engaged`: loads count from here
  hit('2026-10-04', 9, { first: 1 }); hit('2026-10-04', 20, { first: 1 });   // yesterday, before and after this time of day
  view('2026-10-04', '/', 'charms'); hit('2026-10-04', 12, { event: 'lang' });
  hit('2026-10-05', 9, { ref: 'reddit.com', first: 1 }); hit('2026-10-05', 10); hit('2026-10-05', 11, { path: '/es/', ref: 'google.com', first: 1 });
  hit('2026-10-05', 11, { event: '$engaged' });
  view('2026-10-05', '/', 'map'); view('2026-10-05', '/es/', 'map'); view('2026-10-05', '/es/', 'charms');
  hit('2026-10-05', 12, { event: 'screen' }); hit('2026-10-05', 12, { event: 'screen', props: { view: 5 } });
  hit('2026-10-05', 12, { path: '/es/', event: 'lang' });
  for (const to of ['two', 'one', 'nope']) hit('2026-10-05', 13, { event: 'share', props: { to } });
  hit('2026-10-05', 9, { site: 'two', first: 1 }); hit('2026-10-05', 9, { site: 'two', event: 'copy' });
  return db;
}

/* The statements a call sends, kept as they go. */
function recording(db) {
  const seen = [], prepare = db.prepare;
  db.prepare = sql => { const wrap = st => ({ ...st, bind: (...a) => { const b = st.bind(...a); seen.push(b); return b; } }); return wrap(prepare(sql)); };
  return seen;
}

const TODAY = {
  hits: 3, visitors: 2, events: 9, viewsTotal: 3, loads: 3, engaged: 1,
  pages: [{ path: '/', hits: 2, loads: 2, engaged: 1, events: 6 }, { path: '/es/', hits: 1, loads: 1, engaged: 0, events: 3 }],
  refs: [{ ref: null, hits: 1 }, { ref: 'google.com', hits: 1 }, { ref: 'reddit.com', hits: 1 }],   // direct among them; ties by name
  views: [{ view: 'map', hits: 2 }, { view: 'charms', hits: 1 }],
  viewPages: [{ path: '/', view: 'map', hits: 1 }, { path: '/es/', view: 'charms', hits: 1 }, { path: '/es/', view: 'map', hits: 1 }],
  byEvent: [{ event: 'screen', hits: 2 }, { event: 'share', hits: 2 }, { event: 'lang', hits: 1 }],
  eventPages: [{ path: '/', event: 'screen', hits: 2 }, { path: '/', event: 'share', hits: 2 }, { path: '/es/', event: 'lang', hits: 1 }],
  crossings: [{ to: 'two', hits: 1 }],
};

test('the village of a site: its 7 days, today, yesterday up to now and the hours, counted from its hits', async () => {
  const out = await scene(seeded(), { site: 'one', now: NOW });
  assert.equal(out.day, '2026-10-05');
  assert.equal(out.past, false);
  assert.deepEqual(out.pages, [{ value: '/', hits: 6 }, { value: '/es/', hits: 2 }]);
  assert.deepEqual(out.refs, [{ value: 'reddit.com', hits: 2 }, { value: 'google.com', hits: 1 }]);
  assert.deepEqual(out.views, [{ value: 'map', hits: 4 }, { value: 'charms', hits: 2 }]);
  /* the busiest 200, by name: a workshop never trades places with another; a crossing is none */
  assert.deepEqual(out.events, [{ value: 'copy', hits: 1 }, { value: 'lang', hits: 2 }, { value: 'screen', hits: 2 }, { value: 'share', hits: 2 }]);
  assert.deepEqual(out.week, { hits: 8, views: 6 });
  assert.deepEqual(out.today, TODAY);
  assert.deepEqual(out.yesterday, { visitors: 1, pages: [{ path: '/', hits: 1 }] });
  assert.deepEqual(out.hours.filter(h => h.today || h.yesterday), [
    { hour: 9, today: 1, yesterday: 1 }, { hour: 10, today: 1, yesterday: 0 }, { hour: 11, today: 1, yesterday: 0 }, { hour: 20, today: 0, yesterday: 1 }]);
});

test('the same village from the summed days, from some of them, or from none', async () => {
  const db = seeded();
  const fromHits = await scene(db, { site: 'one', now: NOW });
  assert.deepEqual(await rollUp(db, NOW), { from: '2026-09-28', to: '2026-10-04' });
  const seen = recording(db);
  assert.deepEqual(await scene(db, { site: 'one', now: NOW }), fromHits);
  /* summed: only today's hits read one by one, the 6 days before from `day_counts` */
  const one = seen.find(st => /FROM hits WHERE site = \?1 AND day BETWEEN/.test(st.sql));
  assert.deepEqual(one.args, ['one', '2026-10-05', '2026-10-05']);
  assert.deepEqual(seen.find(st => /FROM day_counts/.test(st.sql)).args, ['one', '2026-09-29', '2026-10-04']);
  /* a night missed: the days after the last summed one from `hits` */
  db.sqlite.exec(`UPDATE meta SET value = '2026-10-01' WHERE key = 'summed'; DELETE FROM day_counts WHERE day > '2026-10-01'`);
  assert.deepEqual(await scene(db, { site: 'one', now: NOW }), fromHits);
  /* summed before the week began: all of it from `hits` */
  db.sqlite.exec(`UPDATE meta SET value = '2026-09-20' WHERE key = 'summed'`);
  assert.deepEqual(await scene(db, { site: 'one', now: NOW }), fromHits);
});

test('a past day: the village as that day ended, summed or not', async () => {
  const db = seeded();
  const out = await scene(db, { site: 'one', day: '2026-09-30', now: NOW });
  assert.equal(out.day, '2026-09-30');
  assert.equal(out.past, true);
  assert.deepEqual(out.pages, [{ value: '/', hits: 2 }, { value: '/es/', hits: 1 }]);   // the 7 days that end on it
  assert.deepEqual(out.week, { hits: 3, views: 2 });
  assert.equal(out.today.hits, 2);
  assert.deepEqual(out.today.crossings, [{ to: 'two', hits: 1 }]);
  assert.deepEqual(out.today.byEvent, [{ event: 'copy', hits: 1 }]);
  assert.equal(out.today.loads, 0);   // before the first `$engaged`
  await rollUp(db, NOW);
  assert.deepEqual(await scene(db, { site: 'one', day: '2026-09-30', now: NOW }), out);
  /* the day before, whole: up to its last second in Madrid, not up to this time of day */
  const next = await scene(db, { site: 'one', day: '2026-10-05', now: NOW + 86400000 });
  assert.deepEqual(next.yesterday, { visitors: 2, pages: [{ path: '/', hits: 2 }] });
});

test('today, a day to come, a day that is no date or no day at all: today', async () => {
  const db = seeded();
  for (const day of [undefined, '2026-10-05', '2026-10-06', '2026-13-45', '2026-02-31']) {
    const out = await scene(db, { site: 'one', day, now: NOW });
    assert.equal(out.day, '2026-10-05');
    assert.equal(out.past, false);
    assert.deepEqual(out.yesterday, { visitors: 1, pages: [{ path: '/', hits: 1 }] });   // up to this time of day: the one at 20:00 is not in
  }
  /* the day after the clocks go forward: 10:00 yesterday on the wall clock, though only 23 hours ago */
  const ins = db.sqlite.prepare(`INSERT INTO hits (site, ts, day, path, first) VALUES ('one', ?, '2026-03-29', ?, 1)`);
  ins.run(Date.UTC(2026, 2, 29, 8) / 1000, '/in/'); ins.run(Date.UTC(2026, 2, 29, 8) / 1000 + 1, '/out/');
  const spring = await scene(db, { site: 'one', now: Date.UTC(2026, 2, 30, 8) });
  assert.deepEqual(spring.yesterday, { visitors: 1, pages: [{ path: '/in/', hits: 1 }] });
  assert.equal(spring.hours[10].yesterday, 2);
});

test('a site with no hits answers empty lists and zeros', async () => {
  const out = await scene(seeded(), { site: 'nobody', now: NOW });
  assert.deepEqual([out.pages, out.refs, out.views, out.events], [[], [], [], []]);
  assert.deepEqual(out.week, { hits: 0, views: 0 });
  assert.deepEqual(out.today, { hits: 0, visitors: 0, events: 0, viewsTotal: 0, loads: 0, engaged: 0,
    pages: [], refs: [], views: [], viewPages: [], byEvent: [], eventPages: [], crossings: [] });
  assert.equal(out.hours.length, 24);
  assert.ok(!('live' in out));   // the count of the last 5 minutes is gone: the dashboard shows views and events
});

test('the village reads counts and the page of each hit, never what tells a visitor apart', async () => {
  const db = seeded();
  await rollUp(db, NOW);
  const seen = recording(db);
  await scene(db, { site: 'one', now: NOW });
  for (const st of seen) assert.doesNotMatch(st.sql, /\b(width|country|browser|os|device|lang)\b/, st.sql);
});

test('the summary: each closed day counted once per page, referrer, view and workshop', async () => {
  const db = seeded();
  assert.equal(await behind(db, NOW), true);
  assert.deepEqual(await rollUp(db, NOW), { from: '2026-09-28', to: '2026-10-04' });
  assert.equal(await behind(db, NOW), false);
  const day = d => db.sqlite.prepare(`SELECT site, kind, value, hits FROM day_counts WHERE day = ? AND kind IN ('page', 'ref', 'view', 'other') ORDER BY site, kind, value`).all(d).map(r => ({ ...r }));
  assert.deepEqual(day('2026-09-30'), [
    { site: 'one', kind: 'other', value: 'copy', hits: 1 },   // the share to `two` is a crossing, no workshop
    { site: 'one', kind: 'page', value: '/', hits: 1 }, { site: 'one', kind: 'page', value: '/es/', hits: 1 },
    { site: 'one', kind: 'ref', value: 'reddit.com', hits: 1 },
    { site: 'one', kind: 'view', value: 'map', hits: 2 },
  ]);
  assert.deepEqual(day('2026-10-05'), []);   // today is not closed
  /* again: only the last day summed, counted afresh, so a hit of the moment the day turned is in */
  db.sqlite.exec(`INSERT INTO hits (site, ts, day, path, first) VALUES ('one', ${dayStart('2026-10-05') - 1}, '2026-10-04', '/late/', 0)`);
  assert.deepEqual(await rollUp(db, NOW), { from: '2026-10-04', to: '2026-10-04' });
  assert.deepEqual(day('2026-10-04').filter(r => r.kind === 'page'), [{ site: 'one', kind: 'page', value: '/', hits: 2 }, { site: 'one', kind: 'page', value: '/late/', hits: 1 }]);
  assert.deepEqual(await rollUp(db, NOW + 86400000), { from: '2026-10-04', to: '2026-10-05' });
  /* no hits at all: nothing to sum */
  assert.equal(await rollUp(d1(), NOW), null);
});

test('the days of the history strip: counts per day and the gaps in them, summed or not', async () => {
  const db = seeded(), ask = () => days(db, { site: 'one', from: '2026-09-29', to: '2026-10-05', now: NOW });
  db.sqlite.exec(`INSERT INTO gaps (site, day, since, until, hits, visitors, note) VALUES ('one', '2026-10-04', 1, 2, 4, 2, 'D1 daily cap')`);
  const out = await ask();
  assert.deepEqual(out, { site: 'one', from: '2026-09-29', to: '2026-10-05',
    days: [{ day: '2026-09-30', visitors: 2, hits: 2 }, { day: '2026-10-01', visitors: 0, hits: 1 }, { day: '2026-10-04', visitors: 2, hits: 2 }, { day: '2026-10-05', visitors: 2, hits: 3 }],
    gaps: [{ day: '2026-10-04', since: 1, until: 2, hits: 4, visitors: 2, note: 'D1 daily cap' }] });
  await rollUp(db, NOW);
  const seen = recording(db);
  assert.deepEqual(await ask(), out);
  assert.deepEqual(seen.find(st => /FROM hits/.test(st.sql)).args, ['one', '2026-10-05', '2026-10-05']);   // today only
});

test('the ledger: the same from the summed days, from some of them, or from none', async () => {
  const db = seeded(), ask = (from, to) => stats(db, { site: 'one', from, to, now: NOW });
  const week = await ask('2026-09-30', '2026-10-05');
  assert.deepEqual(week.totals, { hits: 8, visitors: 6, events: 15, loads: 6, engaged: 2 });
  assert.deepEqual(week.days[0], { day: '2026-09-30', hits: 2, visitors: 2, events: 4, engaged: 0 });
  assert.deepEqual(week.path, [{ value: '/', hits: 6, visitors: 4, loads: 5, engaged: 2 }, { value: '/es/', hits: 2, visitors: 2, loads: 1, engaged: 0 }]);
  assert.deepEqual(week.ref, [{ value: 'reddit.com', hits: 2, visitors: 2 }, { value: 'google.com', hits: 1, visitors: 1 }]);
  assert.deepEqual(week.events, [{ value: 'screen', hits: 8 }, { value: 'share', hits: 4 }, { value: 'lang', hits: 2 }, { value: 'copy', hits: 1 }]);   // every event of the site's own: views and crossings too
  assert.deepEqual(week.weekdays, [{ weekday: 0, hits: 2 }, { weekday: 1, hits: 3 }, { weekday: 3, hits: 2 }, { weekday: 4, hits: 1 }]);
  assert.deepEqual(week.widths, [{ bucket: 1200, hits: 8 }]);
  assert.deepEqual(week.hours, [{ hour: 9, hits: 4 }, { hour: 10, hits: 2 }, { hour: 11, hits: 1 }, { hour: 20, hits: 1 }]);
  assert.deepEqual(week.previous, { from: '2026-09-24', to: '2026-09-29', hits: 1, visitors: 1, events: 1, loads: 0, engaged: 0 });
  const ranges = [['2026-09-30', '2026-10-05'], ['2026-10-05', '2026-10-05'], ['2026-10-04', '2026-10-04'], ['2026-09-28', '2026-10-01'], ['2026-08-01', '2026-08-31'], ['2026-10-02', '2026-11-30']];
  const before = []; for (const r of ranges) before.push(await ask(...r));
  await rollUp(db, NOW);
  const same = async how => { for (const [i, r] of ranges.entries()) assert.deepEqual(await ask(...r), before[i], `${how}: ${r}`); };
  const seen = recording(db);
  await same('summed');
  assert.ok(seen.filter(st => /FROM hits/.test(st.sql) && !/MIN\(day\)/.test(st.sql)).every(st => st.args[1] === '2026-10-05'));   // today, and no closed day
  db.sqlite.exec(`UPDATE meta SET value = '2026-10-05' WHERE key = 'summed'`);   // summed past its midnight, hits still coming: today is never the summary's
  await same('today marked as summed');
  db.sqlite.exec(`UPDATE meta SET value = '2026-09-30' WHERE key = 'summed'; DELETE FROM day_counts WHERE day > '2026-09-30'`);
  await same('some summed');
});

test('asked again with `last`, what came after: added up, the same answer a full read gives', async () => {
  const db = seeded(), all = { site: 'one', now: NOW };
  await rollUp(db, NOW);
  /* the day's hits again from none, coming in three lots */
  const rows = db.sqlite.prepare(`SELECT * FROM hits WHERE day = '2026-10-05' ORDER BY id`).all();
  db.sqlite.exec(`DELETE FROM hits WHERE day = '2026-10-05'`);
  const put = list => { for (const r of list) { const { id, ...h } = r; db.sqlite.prepare(`INSERT INTO hits (${Object.keys(h)}) VALUES (${Object.keys(h).map(() => '?')})`).run(...Object.values(h)); } };
  let village = await scene(db, all), list = await visits(db, all);
  for (const lot of [rows.slice(0, 5), rows.slice(5, 6), [], rows.slice(6)]) {
    put(lot);
    const was = plain([village, list]);
    const more = await scene(db, { ...all, since: village.last }), seen = await visits(db, { ...all, since: list.last });
    assert.ok(!('yesterday' in more));
    assert.equal(seen.visits.length, lot.filter(r => r.site === 'one' && r.event !== '$engaged').length);
    const next = [tally.scene(village, more), tally.visits(list, seen)];
    assert.deepEqual(plain([village, list]), was);   // what was kept is left as it was
    [village, list] = next.map(plain);
    const { last, ...whole } = plain(await scene(db, all)), { last: mine, ...sum } = village;
    assert.deepEqual(sum, whole);
    assert.ok(mine >= last);   // another site's hits never move it back
    assert.deepEqual(list.visits.map(v => JSON.stringify(v)).sort(), (await visits(db, all)).visits.map(v => JSON.stringify(v)).sort());
  }
  /* yesterday moves with the clock: given again when asked for */
  const later = { ...all, now: NOW + 8 * 3600000 };
  const more = await scene(db, { ...later, since: village.last, before: true });
  assert.deepEqual(more.yesterday, { visitors: 2, pages: [{ path: '/', hits: 2 }] });
  const { last: _a, ...sum } = plain(tally.scene(village, more)), { last: _b, ...whole } = plain(await scene(db, later));
  assert.deepEqual(sum, whole);
});

test('a page with only a used load since the last time still adds it', async () => {
  const db = seeded(), was = await scene(db, { site: 'one', now: NOW });
  db.sqlite.exec(`INSERT INTO hits (site, ts, day, path, event) VALUES ('one', ${Math.floor(NOW / 1000)}, '2026-10-05', '/es/', '$engaged')`);
  const now = tally.scene(was, await scene(db, { site: 'one', since: was.last, now: NOW }));
  assert.equal(now.today.engaged, 2);
  assert.equal(now.today.pages.find(p => p.path === '/es/').engaged, 1);
});
