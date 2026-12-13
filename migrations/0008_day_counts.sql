-- The closed days' counts, for the ledger too (src/rollup.js), in place of `daily` (0006). The village
-- read its 7 days from there, but /api/stats still counted every hit of its range once per
-- dimension, and D1 bills each time. Same idea, more kinds: per site, kind, day and value, how many
-- hits and how many visitors among them. All of it is what /api/stats answers already, "por página
-- y agregadas diariamente": no combination of two dimensions, nothing about anyone. It goes with
-- the hits it was counted from, past RETENTION_MONTHS (src/index.js, nightly()).
--
-- The key starts by kind, so a read takes only the kinds it draws; WITHOUT ROWID, so a row is
-- read (and billed) once, not once in the index and once in the table.

CREATE TABLE IF NOT EXISTS day_counts (
  site     TEXT    NOT NULL,
  kind     TEXT    NOT NULL,      -- page | used | ref | browser | os | device | country | lang | width | hour | event | view | other (KINDS in src/stats.js)
  day      TEXT    NOT NULL,      -- Madrid's, as the hits'
  value    TEXT    NOT NULL,      -- the path, the referrer host, the browser, the event's name...
  hits     INTEGER NOT NULL,      -- pageviews, or events for `used`, `event`, `view` and `other`
  visitors INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (site, kind, day, value)
) WITHOUT ROWID;

-- The days already summed, counted again here, so nothing has to read them one by one after the
-- deploy: the same statements src/rollup.js runs each night (test/rollup.test.js compares them).
-- On a new database there is no such day, and none is written.

INSERT OR REPLACE INTO day_counts (site, kind, day, value, hits, visitors)
  SELECT site, 'page', day, path AS value, COUNT(*), SUM(first) FROM hits
  WHERE site IN (SELECT id FROM sites) AND day <= (SELECT value FROM meta WHERE key = 'rolled') AND event IS NULL GROUP BY site, day, value;
INSERT OR REPLACE INTO day_counts (site, kind, day, value, hits, visitors)
  SELECT site, 'used', day, path AS value, COUNT(*), SUM(first) FROM hits
  WHERE site IN (SELECT id FROM sites) AND day <= (SELECT value FROM meta WHERE key = 'rolled') AND event = '$engaged' GROUP BY site, day, value;
INSERT OR REPLACE INTO day_counts (site, kind, day, value, hits, visitors)
  SELECT site, 'ref', day, ref AS value, COUNT(*), SUM(first) FROM hits
  WHERE site IN (SELECT id FROM sites) AND day <= (SELECT value FROM meta WHERE key = 'rolled') AND event IS NULL AND ref IS NOT NULL GROUP BY site, day, value;
INSERT OR REPLACE INTO day_counts (site, kind, day, value, hits, visitors)
  SELECT site, 'browser', day, browser AS value, COUNT(*), SUM(first) FROM hits
  WHERE site IN (SELECT id FROM sites) AND day <= (SELECT value FROM meta WHERE key = 'rolled') AND event IS NULL AND browser IS NOT NULL GROUP BY site, day, value;
INSERT OR REPLACE INTO day_counts (site, kind, day, value, hits, visitors)
  SELECT site, 'os', day, os AS value, COUNT(*), SUM(first) FROM hits
  WHERE site IN (SELECT id FROM sites) AND day <= (SELECT value FROM meta WHERE key = 'rolled') AND event IS NULL AND os IS NOT NULL GROUP BY site, day, value;
INSERT OR REPLACE INTO day_counts (site, kind, day, value, hits, visitors)
  SELECT site, 'device', day, device AS value, COUNT(*), SUM(first) FROM hits
  WHERE site IN (SELECT id FROM sites) AND day <= (SELECT value FROM meta WHERE key = 'rolled') AND event IS NULL AND device IS NOT NULL GROUP BY site, day, value;
INSERT OR REPLACE INTO day_counts (site, kind, day, value, hits, visitors)
  SELECT site, 'country', day, country AS value, COUNT(*), SUM(first) FROM hits
  WHERE site IN (SELECT id FROM sites) AND day <= (SELECT value FROM meta WHERE key = 'rolled') AND event IS NULL AND country IS NOT NULL GROUP BY site, day, value;
INSERT OR REPLACE INTO day_counts (site, kind, day, value, hits, visitors)
  SELECT site, 'lang', day, lang AS value, COUNT(*), SUM(first) FROM hits
  WHERE site IN (SELECT id FROM sites) AND day <= (SELECT value FROM meta WHERE key = 'rolled') AND event IS NULL AND lang IS NOT NULL GROUP BY site, day, value;
INSERT OR REPLACE INTO day_counts (site, kind, day, value, hits, visitors)
  SELECT site, 'width', day, (width / 100) * 100 AS value, COUNT(*), SUM(first) FROM hits
  WHERE site IN (SELECT id FROM sites) AND day <= (SELECT value FROM meta WHERE key = 'rolled') AND event IS NULL AND width IS NOT NULL GROUP BY site, day, value;
INSERT OR REPLACE INTO day_counts (site, kind, day, value, hits, visitors)
  SELECT site, 'hour', day, CAST(strftime('%H', ts + CASE WHEN ts >= CAST(strftime('%s', date(strftime('%Y', ts, 'unixepoch') || '-03-25', 'weekday 0')) AS INTEGER) + 3600 AND ts < CAST(strftime('%s', date(strftime('%Y', ts, 'unixepoch') || '-10-25', 'weekday 0')) AS INTEGER) + 3600 THEN 7200 ELSE 3600 END, 'unixepoch') AS INTEGER) AS value, COUNT(*), SUM(first) FROM hits
  WHERE site IN (SELECT id FROM sites) AND day <= (SELECT value FROM meta WHERE key = 'rolled') AND event IS NULL GROUP BY site, day, value;
INSERT OR REPLACE INTO day_counts (site, kind, day, value, hits, visitors)
  SELECT site, 'event', day, +event AS value, COUNT(*), SUM(first) FROM hits
  WHERE site IN (SELECT id FROM sites) AND day <= (SELECT value FROM meta WHERE key = 'rolled') AND (+event IS NOT NULL AND event NOT LIKE '$%') GROUP BY site, day, value;
INSERT OR REPLACE INTO day_counts (site, kind, day, value, hits, visitors)
  SELECT site, 'view', day, json_extract(props, '$.view') AS value, COUNT(*), SUM(first) FROM hits
  WHERE site IN (SELECT id FROM sites) AND day <= (SELECT value FROM meta WHERE key = 'rolled') AND event = 'screen' AND json_type(props, '$.view') = 'text' GROUP BY site, day, value;
INSERT OR REPLACE INTO day_counts (site, kind, day, value, hits, visitors)
  SELECT site, 'other', day, +event AS value, COUNT(*), SUM(first) FROM hits
  WHERE site IN (SELECT id FROM sites) AND day <= (SELECT value FROM meta WHERE key = 'rolled') AND (+event IS NOT NULL AND event NOT LIKE '$%') AND NOT COALESCE(event = 'screen' AND json_type(props, '$.view') = 'text', 0) AND NOT COALESCE(json_type(props, '$.to') = 'text' AND json_extract(props, '$.to') IN (SELECT id FROM sites WHERE id <> hits.site), 0) GROUP BY site, day, value;

-- The last day summed, under a key of its own: a Worker of before that runs meanwhile finds neither
-- `rolled` nor `daily`, reads the week from `hits` as it did, and cannot move this one.
INSERT OR REPLACE INTO meta (key, value) SELECT 'summed', value FROM meta WHERE key = 'rolled';
DELETE FROM meta WHERE key = 'rolled';
DROP TABLE IF EXISTS daily;
