import test from 'node:test';
import assert from 'node:assert/strict';
import { validateGap, saveGap } from '../src/gaps.js';
import { days } from '../src/stats.js';
import { removeSite } from '../src/sites.js';
import { nightly } from '../src/index.js';
import { dayStart } from '../src/clock.js';
import { d1 } from './d1.js';

const at = (day, h, m = 0) => dayStart(day) + h * 3600 + m * 60;   // Madrid's wall clock that day (no clock change in these days)

test('a gap is one stretch of one Madrid day, with whole estimates or none', () => {
  const ok = validateGap({ site: 'one', since: at('2026-12-05', 22, 25), until: at('2026-12-06', 0), hits: '27', visitors: 13, note: '  D1 daily read cap  ' });
  assert.deepEqual(ok.gap, { site: 'one', day: '2026-12-05', since: at('2026-12-05', 22, 25), until: at('2026-12-06', 0), hits: 27, visitors: 13, note: 'D1 daily read cap' });
  /* up to midnight is still that day; past it, two rows */
  assert.match(validateGap({ site: 'one', since: at('2026-12-05', 22, 25), until: at('2026-12-06', 1) }).error, /one Madrid day/);
  assert.deepEqual(validateGap({ site: 'one', since: at('2026-12-06', 0), until: at('2026-12-06', 1) }).gap.day, '2026-12-06');
  assert.deepEqual(validateGap({ site: 'one', since: 10, until: 20 }).gap.hits, null);   // not known
  for (const bad of [{}, { site: 'one', since: 20, until: 10 }, { site: 'one', since: 'x', until: 10 }, { site: 'one', since: 1, until: 2, hits: -1 }, { site: 'one', since: 1, until: 2, visitors: 1.5 }])
    assert.ok(validateGap(bad).error, JSON.stringify(bad));
  assert.equal(validateGap({ site: 'one', since: 1, until: 2, note: 'x'.repeat(500) }).gap.note.length, 140);
});

test('the strip\'s days carry their gaps; a site, or the retention, takes them away', async () => {
  const db = d1();
  db.sqlite.exec(`INSERT INTO sites (id, name, origins) VALUES ('one', 'One', 'https://one.example'), ('two', 'Two', 'https://two.example')`);
  const keep = g => saveGap(db, validateGap(g).gap).run();
  await keep({ site: 'one', since: at('2026-12-05', 22, 25), until: at('2026-12-06', 0), hits: 20, visitors: 10, note: 'cap' });
  await keep({ site: 'one', since: at('2026-12-05', 22, 25), until: at('2026-12-06', 0), hits: 27, visitors: 13, note: 'cap' });   // the same start: replaced
  await keep({ site: 'one', since: at('2026-12-06', 0), until: at('2026-12-06', 1), hits: 18, visitors: 14 });
  await keep({ site: 'two', since: at('2026-12-05', 22, 25), until: at('2026-12-06', 0), hits: 8, visitors: 6 });
  await keep({ site: 'one', since: at('2024-01-02', 10), until: at('2024-01-02', 11), hits: 1 });
  const out = await days(db, { site: 'one', from: '2026-12-01', to: '2026-12-07' });
  assert.deepEqual(out.gaps, [
    { day: '2026-12-05', since: at('2026-12-05', 22, 25), until: at('2026-12-06', 0), hits: 27, visitors: 13, note: 'cap' },
    { day: '2026-12-06', since: at('2026-12-06', 0), until: at('2026-12-06', 1), hits: 18, visitors: 14, note: null },
  ]);
  assert.deepEqual((await days(db, { site: 'one', from: '2026-12-06', to: '2026-12-06' })).gaps.map(g => g.day), ['2026-12-06']);
  await nightly({ DB: db, RETENTION_MONTHS: '25' }, new Date(Date.UTC(2026, 11, 7, 23)));
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM gaps WHERE day < '2025-01-01'").get().n, 0);   // past the retention, with the hits
  await removeSite(db, 'one');
  assert.deepEqual(db.sqlite.prepare('SELECT site FROM gaps').all().map(r => r.site), ['two']);
});
