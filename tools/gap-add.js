#!/usr/bin/env node
/* Notes a time the counter was down (src/gaps.js): a stretch of one Madrid day of one site, with
   the pageviews and visitors it missed as estimated from outside. The dashboard shows it beside
   the day's counts, never added into them. Times are Madrid's wall clock; the end is when hits
   were written again (a stretch to midnight ends at the next day's 00:00). Local by default;
   --remote for the deployed database. The same site and start again replaces it; --remove drops it.
     npm run gap:add -- pharloom "2026-12-05 22:25" "2026-12-06 00:00" --pageviews 27 --visitors 13 --note "D1 daily read cap" --remote
     npm run gap:add -- pharloom "2026-12-05 22:25" --remove --remote */
import { spawnSync } from 'node:child_process';
import { fromWall } from '../src/clock.js';
import { validateGap } from '../src/gaps.js';

const args = process.argv.slice(2), opts = {}, rest = [];
const FLAGS = ['--pageviews', '--visitors', '--note', '--persist-to'];
for (let i = 0; i < args.length; i++) {
  if (FLAGS.includes(args[i])) opts[args[i].slice(2)] = args[++i];
  else if (args[i] === '--remote' || args[i] === '--remove') opts[args[i].slice(2)] = true;
  else rest.push(args[i]);
}
const usage = () => {
  console.error('usage: npm run gap:add -- <site> "<YYYY-MM-DD HH:MM>" "<YYYY-MM-DD HH:MM>" [--pageviews <n>] [--visitors <n>] [--note "<why>"] [--remote]\n' +
                '       npm run gap:add -- <site> "<YYYY-MM-DD HH:MM>" --remove [--remote]   (Madrid time)');
  process.exit(2);
};
/* "2026-12-05 22:25", Madrid's wall clock -> unix seconds */
function madrid(text) {
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}):(\d{2})$/.exec(text || '');
  if (!m) return NaN;
  const wall = Date.parse(`${m[1]}T${m[2]}:${m[3]}:00Z`) / 1000;
  return Number.isNaN(wall) ? NaN : fromWall(wall);
}
const [site, from, to] = rest;
if (!site || !from || (!to && !opts.remove)) usage();
const q = s => s == null ? 'NULL' : typeof s === 'number' ? String(s) : `'${String(s).replace(/'/g, "''")}'`;
let sql;
if (opts.remove) {
  const since = madrid(from);
  if (Number.isNaN(since)) usage();
  sql = `DELETE FROM gaps WHERE site = ${q(site)} AND since = ${since};`;
} else {
  const v = validateGap({ site, since: madrid(from), until: madrid(to), hits: opts.pageviews, visitors: opts.visitors, note: opts.note });
  if (v.error) { console.error(v.error); process.exit(2); }
  const g = v.gap;
  sql = `INSERT INTO gaps (site, day, since, until, hits, visitors, note) VALUES (${[g.site, g.day, g.since, g.until, g.hits, g.visitors, g.note].map(q).join(', ')})
         ON CONFLICT(site, day, since) DO UPDATE SET until = excluded.until, hits = excluded.hits, visitors = excluded.visitors, note = excluded.note;`;
  console.log(`${g.site}, ${g.day}: ${from} to ${to} Madrid time, ${g.hits ?? '?'} pageviews and ${g.visitors ?? '?'} visitors not counted${g.note ? ` (${g.note})` : ''}`);
}
const argv = ['wrangler', 'd1', 'execute', 'DB', opts.remote ? '--remote' : '--local', '--command', sql];
if (opts['persist-to']) argv.push('--persist-to', opts['persist-to']);
const r = spawnSync('npx', argv, { stdio: 'inherit' });
process.exit(r.status);
