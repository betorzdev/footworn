import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { stats, eventStats, scene, days, visits } from '../src/stats.js';
import { rollUp } from '../src/rollup.js';
import { nightly } from '../src/index.js';
import { d1 } from './d1.js';

/* D1 bills every row a query reads, and the dashboard left open asks again and again: each read
   of `hits` has to be held to its days by an index, never to every row the site ever had. The
   statements are the API's own, planned by SQLite on the schema the migrations build (D1 keeps
   no statistics, and neither does this). */
const sqlite = new DatabaseSync(':memory:');
for (const f of readdirSync(new URL('../migrations/', import.meta.url)).sort()) sqlite.exec(readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));

/* A D1 stand-in that keeps every statement and answers no row. */
function recorder() {
  const seen = [];
  const st = (sql, args) => ({ sql, args, first: async () => null, all: async () => ({ results: [] }) });
  return {
    seen,
    prepare(sql) { return { bind(...args) { const s = st(sql, args); seen.push(s); return s; } }; },
    batch: async list => list.map(() => ({ results: [] })),
  };
}

const NOW = Date.UTC(2026, 9, 5, 12, 0, 30);
const range = { site: 'one', from: '2026-09-06', to: '2026-10-05' };

test('every read of hits, of the summary and of the gaps is held to its days by an index', async () => {
  const db = recorder();
  await stats(db, { ...range, now: NOW });
  await eventStats(db, { ...range, name: 'copy' });
  await eventStats(db, { ...range, name: 'screen' });
  await scene(db, { site: 'one', now: NOW });
  await scene(db, { site: 'one', since: 7, before: true, now: NOW });
  await days(db, { ...range, now: NOW });
  await visits(db, { site: 'one', now: NOW });
  await visits(db, { site: 'one', since: 7, now: NOW });
  /* the summary and the nightly cron, on a real database so that they have a site to go through */
  const real = d1(), prepare = real.prepare;
  real.sqlite.exec(`INSERT INTO sites (id, name, origins) VALUES ('one', 'One', 'https://one.example');
                    INSERT INTO hits (site, ts, day, path) VALUES ('one', 1790000000, '2026-09-20', '/')`);
  real.prepare = sql => { const st = prepare(sql); return { ...st, bind: (...a) => { const b = st.bind(...a); db.seen.push(b); return b; } }; };
  await rollUp(real, NOW);
  await scene(real, { site: 'one', now: NOW });
  await stats(real, { ...range, now: NOW });
  await days(real, { ...range, now: NOW });
  await nightly({ DB: real, RETENTION_MONTHS: '25' }, new Date(NOW));
  assert.ok(db.seen.some(st => /INSERT INTO day_counts/.test(st.sql)) && db.seen.some(st => /FROM day_counts/.test(st.sql)));
  assert.equal(db.seen.filter(st => /^SELECT .* FROM gaps WHERE site/.test(st.sql)).length, 4);   // the ledger's days and the strip's, with no day summed and with them
  assert.ok(db.seen.some(st => /DELETE FROM gaps/.test(st.sql)));
  assert.ok(db.seen.length > 30);
  for (const { sql, args } of db.seen) {
    if (!/\b(hits|day_counts|gaps)\b/.test(sql)) continue;   // `meta` and `sites`: a handful of rows
    /* each site's first day, before the summary's first run: the first entry of (site, day), one row */
    if (/^SELECT MIN\(day\) AS day FROM hits WHERE site = \?1$/.test(sql)) {
      assert.deepEqual(sqlite.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args).map(r => r.detail), ['SEARCH hits USING COVERING INDEX hits_site_day (site=?)']);
      continue;
    }
    const plan = sqlite.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args).map(r => r.detail);
    const reads = plan.filter(d => /^(SCAN|SEARCH) (hits|day_counts|gaps)\b/.test(d));
    assert.ok(reads.length, sql);
    /* the day `$engaged` started: the first entry of (site, event, day), one row */
    if (/MIN\(day\)/.test(sql)) { assert.deepEqual(reads, ['SEARCH hits USING COVERING INDEX hits_site_named (site=? AND event=?)']); continue; }
    for (const d of reads) assert.match(d, /^SEARCH (hits|day_counts|gaps) USING .*\bday[=><]/, `${d}\n${sql}`);
    /* D1 bills again every row sorted or grouped on the side: what the open dashboard asks for
       does neither (but the summary's own nightly counting, and the ledger's lists from the few rows of it) */
    if (/^SELECT/.test(sql) && !/FROM day_counts[\s\S]*GROUP BY kind, value/.test(sql) && !/event = \?2/.test(sql)) assert.ok(!plan.some(d => /TEMP B-TREE/.test(d)), `${plan.join('; ')}\n${sql}`);
  }
});

/* Writes are billed by the index entry: a `screen`, most of the hits, has one, and whatever
   names another event finds it through the index `screen` left. */
test('a screen writes no entry in the event index, and the other events are read through it', async () => {
  const index = sqlite.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'hits' ORDER BY name").all();
  assert.deepEqual(index.map(i => i.name), ['hits_site_day', 'hits_site_named']);
  assert.match(index[1].sql, /WHERE event IS NULL OR event <> 'screen'$/);
  const planOf = async name => {
    const db = recorder();
    await eventStats(db, { ...range, name });
    return db.seen.map(({ sql, args }) => sqlite.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args).map(r => r.detail).find(d => /hits/.test(d)));
  };
  assert.deepEqual(await planOf('copy'), ['SEARCH hits USING INDEX hits_site_named (site=? AND event=? AND day>? AND day<?)']);
  assert.deepEqual(await planOf('screen'), ['SEARCH hits USING INDEX hits_site_day (site=? AND day>? AND day<?)']);
});

test('the detail of an event: its days, pages and properties, the busiest first', async () => {
  const db = d1();
  const ins = db.sqlite.prepare("INSERT INTO hits (site, ts, day, path, event, props) VALUES (?, 1, ?, ?, ?, ?)");
  for (const name of ['screen', 'copy']) {
    ins.run('one', '2026-10-02', '/b/', name, '{"view":"map","lang":"es"}');
    ins.run('one', '2026-10-01', '/', name, '{"view":"map","lang":"en"}');
    ins.run('one', '2026-10-01', '/', name, '{"view":"game"}');
    ins.run('one', '2026-10-01', '/a/', name, null);
    ins.run('one', '2026-08-01', '/', name, null);          // out of the range
    ins.run('two', '2026-10-01', '/', name, null);          // another site
    assert.deepEqual(await eventStats(db, { ...range, name }), { site: 'one', name, from: range.from, to: range.to,
      totals: { hits: 4 },
      days: [{ day: '2026-10-01', hits: 3 }, { day: '2026-10-02', hits: 1 }],
      paths: [{ value: '/', hits: 2 }, { value: '/a/', hits: 1 }, { value: '/b/', hits: 1 }],
      props: { lang: [{ value: 'en', hits: 1 }, { value: 'es', hits: 1 }], view: [{ value: 'map', hits: 2 }, { value: 'game', hits: 1 }] } });
  }
  assert.deepEqual((await eventStats(db, { ...range, name: 'none' })).totals, { hits: 0 });
});
