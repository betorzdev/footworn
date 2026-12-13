import test from 'node:test';
import assert from 'node:assert/strict';
import { visits } from '../src/stats.js';
import { d1 } from './d1.js';

const NOW = Date.UTC(2026, 9, 3, 12, 0, 30), SECS = Math.floor(NOW / 1000);
function withHits(rows) {
  const db = d1();
  const ins = db.sqlite.prepare(`INSERT INTO hits (site, ts, day, path, event, props, ref, browser, os, device, width, country, lang, first)
                                 VALUES ('one', ?, ?, ?, ?, ?, NULL, 'Safari', 'iOS', 'phone', 393, 'ES', 'es', ?)`);
  for (const { ts = SECS, day = '2026-10-03', path = '/', event = null, props = null, first = 0 } of rows) ins.run(ts, day, path, event, props, first);
  return db;
}
const ask = (db, o) => visits(db, { site: 'one', now: NOW, ...o });

test('today only, rounded: no width, no second, no id', async () => {
  const out = await ask(withHits([{ day: '2026-10-02', path: '/old/' }, { first: 1 }]));
  assert.equal(out.day, '2026-10-03');
  assert.deepEqual(out.visits, [{ minute: SECS - 30, path: '/', ref: null, device: 'phone', browser: 'Safari', os: 'iOS', lang: 'es', country: 'ES', first: 1, event: null, props: null }]);
});

test('newest first: a page\'s view and the action on it, sent in the same second, keep their order', async () => {
  const out = await ask(withHits([{ path: '/a/' }, { path: '/b/' }, { path: '/late/', ts: SECS - 5 }]));
  assert.deepEqual(out.visits.map(v => v.path), ['/b/', '/a/', '/late/']);
});

test('the newest 2000, and with `since` only what came after', async () => {
  const db = withHits(Array.from({ length: 2005 }, (_, i) => ({ path: `/${i}/` })));
  const out = await ask(db);
  assert.equal(out.visits.length, 2000);
  assert.deepEqual([out.visits[0].path, out.visits[1999].path, out.last], ['/2004/', '/5/', 2005]);
  assert.deepEqual((await ask(db, { since: 2003 })).visits.map(v => v.path), ['/2004/', '/2003/']);
  const none = await ask(db, { since: 2005 });
  assert.deepEqual([none.visits, none.last], [[], 2005]);
});

test('props come parsed, and bad JSON becomes null', async () => {
  const out = await ask(withHits([{ event: 'share', props: '{bad' }, { event: 'screen', props: '{"view":"map"}' }]));
  assert.deepEqual(out.visits.map(v => v.props), [{ view: 'map' }, null]);
});

test('$engaged rows stay out of the list: they would join two rows', async () => {
  const out = await ask(withHits([{}, { event: '$engaged' }]));
  assert.deepEqual(out.visits.map(v => v.event), [null]);
});
