/* A D1 stand-in on a real SQLite (node:sqlite), with the schema the migrations build: what the
   Worker's code reads and writes runs as it would, for the tests that check answers and not
   statements. `batch` is one transaction, as D1's. Not a test file (npm test runs *.test.js). */

import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

export function d1() {
  const sqlite = new DatabaseSync(':memory:');
  for (const f of readdirSync(new URL('../migrations/', import.meta.url)).sort()) sqlite.exec(readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
  const plain = rows => rows.map(r => ({ ...r }));   // node:sqlite's rows have no prototype
  const exec = (sql, args) => {
    const st = sqlite.prepare(sql);
    if (st.columns().length) return { results: plain(st.all(...args)) };
    const r = st.run(...args);
    return { results: [], meta: { changes: Number(r.changes) } };
  };
  const stmt = (sql, args = []) => ({
    sql, args,
    bind: (...a) => stmt(sql, a),
    all: async () => exec(sql, args),
    first: async () => exec(sql, args).results[0] ?? null,
    run: async () => exec(sql, args),
  });
  return {
    sqlite,
    prepare: sql => stmt(sql),
    batch: async list => {
      sqlite.exec('BEGIN');
      try { const out = list.map(s => exec(s.sql, s.args)); sqlite.exec('COMMIT'); return out; }
      catch (e) { sqlite.exec('ROLLBACK'); throw e; }
    },
  };
}
