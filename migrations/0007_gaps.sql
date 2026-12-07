-- The times the counter was down (D1 over its daily cap, say): hits posted then were answered and
-- never written. Each row is the owner's note about one stretch of one Madrid day of one site,
-- with how many pageviews and visitors it missed, estimated by the owner from outside (Cloudflare's
-- request counts against the hits written). Written by hand (`npm run gap:add`), never by a visit:
-- nothing in it is about anyone, it is a count like the ones the API answers, and it goes with the
-- hits of its day past RETENTION_MONTHS (src/index.js, nightly()). The hits stay as they were:
-- the dashboard shows the estimate next to them, never added into them.

CREATE TABLE IF NOT EXISTS gaps (
  site     TEXT    NOT NULL,
  day      TEXT    NOT NULL,      -- the Madrid day the stretch is in: one that crosses midnight is two rows
  since    INTEGER NOT NULL,      -- unix seconds, when hits stopped being written
  until    INTEGER NOT NULL,      -- unix seconds, when they were written again
  hits     INTEGER,               -- pageviews not counted, estimated; NULL: not known
  visitors INTEGER,               -- visitors not counted, estimated; NULL: not known
  note     TEXT,                  -- why, in a few words
  PRIMARY KEY (site, day, since)
);
