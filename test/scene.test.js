import test from 'node:test';
import assert from 'node:assert/strict';
import { scene, used, days } from '../src/stats.js';
import { rollUp, behind } from '../src/rollup.js';
import { dayStart } from '../src/clock.js';
import { d1 } from './d1.js';

/* A D1 stand-in that records every statement and answers the batch with the rows given, in order
   (for `used`; `scene` runs on a real SQLite, ./d1.js). */
function fakeDb(answers) {
  const seen = [];
  return {
    seen,
    prepare(sql) { return { bind(...args) { const st = { sql, args, first: async () => null }; seen.push(st); return st; } }; },
    batch: async list => list.map((st, i) => ({ results: answers[i] || [] })),
  };
}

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
  /* summed: only today's hits read one by one, the 6 days before from `daily` */
  const one = seen.find(st => /FROM hits WHERE site = \?1 AND day BETWEEN/.test(st.sql));
  assert.deepEqual(one.args, ['one', '2026-10-05', '2026-10-05']);
  assert.deepEqual(seen.find(st => /FROM daily/.test(st.sql)).args, ['one', '2026-09-29', '2026-10-04']);
  /* a night missed: the days after the last summed one from `hits` */
  db.sqlite.exec(`UPDATE meta SET value = '2026-10-01' WHERE key = 'rolled'; DELETE FROM daily WHERE day > '2026-10-01'`);
  assert.deepEqual(await scene(db, { site: 'one', now: NOW }), fromHits);
  /* summed before the week began: all of it from `hits` */
  db.sqlite.exec(`UPDATE meta SET value = '2026-09-20' WHERE key = 'rolled'`);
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
  const seen = recording(db);
  await scene(db, { site: 'one', day: '2026-09-20', now: NOW });
  assert.deepEqual(seen.find(st => /SUM\(first\) AS visitors/.test(st.sql)).args, ['one', '2026-09-19', Date.UTC(2026, 8, 19, 22) / 1000 - 1]);
});

test('today, a day to come, a day that is no date or no day at all: today', async () => {
  const db = seeded();
  for (const day of [undefined, '2026-10-05', '2026-10-06', '2026-13-45', '2026-02-31']) {
    const seen = recording(db);
    const out = await scene(db, { site: 'one', day, now: NOW });
    assert.equal(out.day, '2026-10-05');
    assert.equal(out.past, false);
    assert.deepEqual(seen.find(st => /SUM\(first\) AS visitors/.test(st.sql)).args, ['one', '2026-10-04', Math.floor(NOW / 1000) - 86400]);
  }
  /* the day after the clocks go forward: 10:00 yesterday on the wall clock, though only 23 hours ago */
  const seen = recording(db);
  await scene(db, { site: 'one', now: Date.UTC(2026, 2, 30, 8) });
  assert.deepEqual(seen.find(st => /GROUP BY path ORDER BY hits DESC, path/.test(st.sql)).args, ['one', '2026-03-29', Date.UTC(2026, 2, 29, 8) / 1000]);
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
  const day = d => db.sqlite.prepare(`SELECT site, kind, value, hits FROM daily WHERE day = ? ORDER BY site, kind, value`).all(d).map(r => ({ ...r }));
  assert.deepEqual(day('2026-09-30'), [
    { site: 'one', kind: 'event', value: 'copy', hits: 1 },   // the share to `two` is a crossing, no workshop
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

test('the days of the history strip: counts per day and the gaps in them, nothing else', async () => {
  const rows = [{ day: '2026-10-04', visitors: 3, hits: 5 }, { day: '2026-10-05', visitors: 1, hits: 1 }];
  const gaps = [{ day: '2026-10-04', since: 1, until: 2, hits: 4, visitors: 2, note: 'D1 daily cap' }];
  const db = fakeDb([rows, gaps]);
  const out = await days(db, { site: 'one', from: '2026-09-06', to: '2026-10-05' });
  assert.deepEqual(out, { site: 'one', from: '2026-09-06', to: '2026-10-05', days: rows, gaps });
  const [counts, notes] = db.seen;
  assert.deepEqual(counts.args, ['one', '2026-09-06', '2026-10-05']);
  assert.deepEqual(notes.args, ['one', '2026-09-06', '2026-10-05']);
  assert.match(counts.sql, /SUM\(first\) AS visitors, COUNT\(\*\) AS hits/);
  assert.match(counts.sql, /event IS NULL GROUP BY day ORDER BY day/);
  assert.match(notes.sql, /FROM gaps WHERE site = \?1 AND day BETWEEN \?2 AND \?3/);
  for (const bad of [' ts', 'country', 'browser', 'width', 'path']) assert.ok(!counts.sql.includes(bad), bad);
});

test('what never comes live: today\'s loads and used loads, and yesterday up to this time of day', async () => {
  const pages = [{ path: '/', loads: 10, engaged: 6 }, { path: '/es/', loads: 3, engaged: 1 }, { path: '/old/', loads: 0, engaged: 1 }];
  const before = [{ path: '/', hits: 7, visitors: 4 }, { path: '/es/', hits: 2, visitors: 1 }];
  const db = fakeDb([pages, before]);
  db.prepare = (sql) => ({ bind: (...args) => { const st = { sql, args, first: async () => ({ day: '2026-10-01' }) }; db.seen.push(st); return st; } });
  const out = await used(db, { site: 'one', now: NOW });
  assert.deepEqual(out, { site: 'one', day: '2026-10-05', now: Math.floor(NOW / 1000), loads: 13, engaged: 8, pages,
    yesterday: { visitors: 5, pages: [{ path: '/', hits: 7 }, { path: '/es/', hits: 2 }] } });
  const [since, today, yesterday] = db.seen;
  assert.match(since.sql, /MIN\(day\)/);
  assert.deepEqual(today.args, ['one', '2026-10-05']);
  assert.match(today.sql, /day >= '2026-10-01'/);   // loads since the tracker first sent `$engaged`, as `scene` counts them
  assert.deepEqual(yesterday.args, ['one', '2026-10-04', Date.UTC(2026, 9, 4, 12, 0, 30) / 1000]);   // up to this time of day
  for (const st of [today, yesterday]) for (const bad of ['country', 'browser', 'width', 'props']) assert.ok(!st.sql.includes(bad), bad);
});
