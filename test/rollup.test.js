import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { rollUp, behind, MAX_DAYS } from '../src/rollup.js';
import worker from '../src/index.js';
import { dayStart } from '../src/clock.js';
import { d1 } from './d1.js';

const NOW = Date.UTC(2026, 9, 5, 12, 0, 30);   // Madrid's 2026-10-05
const rolled = db => (db.sqlite.prepare("SELECT value FROM meta WHERE key = 'summed'").get() || {}).value;
function withHits(days) {
  const db = d1();
  db.sqlite.exec(`INSERT INTO sites (id, name, origins) VALUES ('one', 'One', 'https://one.example')`);
  const ins = db.sqlite.prepare(`INSERT INTO hits (site, ts, day, path) VALUES ('one', ?, ?, '/')`);
  for (const d of days) ins.run(dayStart(d) + 3600, d);
  return db;
}

test('one run at a time: a run that finds the turn taken leaves it, and a turn left behind lapses', async () => {
  const db = withHits(['2026-10-01']);
  db.sqlite.prepare("INSERT INTO meta (key, value) VALUES ('rolling', ?)").run(String(Math.floor(NOW / 1000) - 10));
  assert.equal(await rollUp(db, NOW), null);
  assert.equal(rolled(db), undefined);
  assert.deepEqual(await rollUp(db, NOW + 301000), { from: '2026-10-01', to: '2026-10-04' });   // five minutes on: lapsed
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM meta WHERE key = 'rolling'").get().n, 0);   // given back
});

test('a month of days at most per run, the next run going on from there', async () => {
  const db = withHits(['2026-08-01', '2026-09-15', '2026-10-04']);
  assert.deepEqual(await rollUp(db, NOW), { from: '2026-08-01', to: '2026-08-31' });
  assert.equal(MAX_DAYS, 31);
  assert.equal(await behind(db, NOW), true);
  assert.deepEqual(await rollUp(db, NOW), { from: '2026-08-31', to: '2026-09-30' });
  assert.deepEqual(await rollUp(db, NOW), { from: '2026-09-30', to: '2026-10-04' });
  assert.equal(await behind(db, NOW), false);
  assert.equal(db.sqlite.prepare("SELECT SUM(hits) AS n FROM day_counts WHERE kind = 'page'").get().n, 3);
});

test('the last day summed only moves forward, and nothing to sum still marks the days as summed', async () => {
  const db = withHits(['2026-10-03']);
  await rollUp(db, NOW + 86400000);   // a run of tomorrow, done first
  assert.equal(rolled(db), '2026-10-05');
  await rollUp(db, NOW);   // a run of today that ends after it
  assert.equal(rolled(db), '2026-10-05');
  const empty = d1();
  assert.equal(await rollUp(empty, NOW), null);
  assert.equal(await behind(empty, NOW), false);   // so every load does not try again
});

test('the migration counts the days already summed as the nightly run does, and drops what it replaces', async () => {
  const dir = new URL('../migrations/', import.meta.url), files = readdirSync(dir).sort(), n = files.indexOf('0008_day_counts.sql');
  const sql = f => readFileSync(new URL(f, dir), 'utf8');
  const fill = db => {
    db.exec(`INSERT INTO sites (id, name, origins) VALUES ('one', 'One', 'https://one.example'), ('two', 'Two', 'https://two.example')`);
    const ins = db.prepare(`INSERT INTO hits (site, ts, day, path, event, props, ref, browser, os, device, width, country, lang, first) VALUES (?, ?, ?, ?, ?, ?, ?, 'Firefox', 'Linux', 'phone', ?, 'ES', ?, ?)`);
    for (const [d, h] of [['2026-10-02', 1], ['2026-10-02', 23], ['2026-10-03', 9], ['2026-10-04', 12], ['2026-10-05', 8]]) for (const site of ['one', 'two']) {
      const at = dayStart(d) + h * 3600;
      ins.run(site, at, d, '/', null, null, 'reddit.com', 390, 'es', 1); ins.run(site, at, d, '/map/', null, null, null, null, null, 0);
      ins.run(site, at, d, '/', '$engaged', null, null, 390, 'es', 0); ins.run(site, at, d, '/', 'screen', '{"view":"map"}', null, 390, 'es', 0);
      ins.run(site, at, d, '/', 'sister', '{"to":"two"}', null, 390, 'es', 0); ins.run(site, at, d, '/', 'copy', null, null, 390, 'es', 0);
    }
  };
  const old = new DatabaseSync(':memory:');
  for (const f of files.slice(0, n)) old.exec(sql(f));
  fill(old); old.exec("INSERT INTO meta (key, value) VALUES ('rolled', '2026-10-04')");
  for (const f of files.slice(n)) old.exec(sql(f));
  const fresh = d1(); fill(fresh.sqlite); await rollUp(fresh, NOW);
  const all = db => db.prepare('SELECT * FROM day_counts ORDER BY site, kind, day, value').all().map(r => ({ ...r }));
  assert.ok(all(old).length > 50);
  assert.deepEqual(all(old), all(fresh.sqlite));
  assert.deepEqual(old.prepare('SELECT key, value FROM meta').all().map(r => ({ ...r })), [{ key: 'summed', value: '2026-10-04' }]);
  assert.throws(() => old.prepare('SELECT * FROM daily'), /no such table/);
});

test('a hit for a site removed meanwhile is not written', async () => {
  const db = d1();
  db.sqlite.exec(`INSERT INTO sites (id, name, origins) VALUES ('one', 'One', 'https://one.example')`);
  const post = () => worker.fetch(new Request('https://footworn.example/c', {
    method: 'POST', headers: { Origin: 'https://one.example', 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0' },
    body: JSON.stringify({ s: 'one', p: '/', r: '', w: 1280, l: 'en' }),
  }), { DB: db }, { waitUntil() {} });
  await post();
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM hits').get().n, 1);
  /* the site goes between the collector's look-up and its write */
  const prepare = db.prepare;
  db.prepare = sql => { if (sql.startsWith('INSERT INTO hits')) db.sqlite.exec("DELETE FROM sites WHERE id = 'one'"); return prepare(sql); };
  await post();
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM hits').get().n, 1);
});
