-- D1 bills every index entry written. A view opened (`screen`) is most of what a busy site sends,
-- and nothing looks one up by its name but the ledger's detail of it: it leaves the
-- (site, event, day) index, so it writes two rows, not three. Pageviews and every other event
-- stay. SQLite uses a partial index only for a query that says its condition, so the reads that
-- name an event add `NAMED` (src/stats.js).
--
-- Order: `npm run deploy` first, then this: the new Worker reads well with either index, the old
-- one would read every hit of a site to find its first `$engaged`.
-- Cost, once: one row written per pageview and event kept but `screen`; run it on a quiet day.

CREATE INDEX IF NOT EXISTS hits_site_named ON hits (site, event, day) WHERE event IS NULL OR event <> 'screen';
DROP INDEX IF EXISTS hits_site_event;
