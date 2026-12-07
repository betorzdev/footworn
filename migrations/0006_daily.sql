-- The closed days, counted once (src/rollup.js). The village reads its 7 days from here and only
-- today from `hits`, so what it costs no longer grows with the visits: a dashboard reads a few
-- hundred of these rows where it read every hit of the week. Counts per day and per value of one
-- dimension (a page, a referrer host, a view, an event name), each one already a count the API
-- answers: nothing new about anyone is kept, and it goes with the hits it was counted from, past
-- RETENTION_MONTHS (src/index.js, nightly()). Built again from `hits` whenever needed.

CREATE TABLE IF NOT EXISTS daily (
  site  TEXT    NOT NULL,
  day   TEXT    NOT NULL,      -- Madrid's, as the hits'
  kind  TEXT    NOT NULL,      -- page | ref | view | event
  value TEXT    NOT NULL,      -- the path, the referrer host, the view, the event's name
  hits  INTEGER NOT NULL,      -- pageviews (page, ref), views opened (view), events (event)
  PRIMARY KEY (site, day, kind, value)
);
