/* The dashboard's clock is Madrid's, as the API's days are (src/clock.js, the same rule): UTC+1,
   and UTC+2 from the last Sunday of March to the last Sunday of October, both changes at
   01:00 UTC. `wall()` is now (or `ms`) as a Date whose UTC fields read Madrid's wall clock:
   getUTCHours() is the hour in Madrid. `day()` is Madrid's day, "2026-10-01"; `hm()` a time of it. */
(function () {
  'use strict';
  function lastSunday(y, m) { var end = new Date(Date.UTC(y, m + 1, 0)); return Date.UTC(y, m + 1, -end.getUTCDay(), 1); }
  function offset(ms) { var y = new Date(ms).getUTCFullYear(); return ms >= lastSunday(y, 2) && ms < lastSunday(y, 9) ? 7200000 : 3600000; }
  function wall(ms) { ms = ms == null ? Date.now() : ms; return new Date(ms + offset(ms)); }
  function day(ms) { return wall(ms).toISOString().slice(0, 10); }
  /* A moment (unix seconds) as Madrid's "22:24" on `of`, its day: the next day's midnight, where
     a stretch that runs to the end of the day stops, is "24:00". */
  function hm(secs, of) { var w = wall(secs * 1000); return day(secs * 1000) > of ? '24:00' : w.toISOString().slice(11, 16); }
  /* The gaps (the API's `gaps`: the times the counter was down) of `of`, one site's or several
     sites' together: what they missed, added up (`known`: whether any gave a number), and their
     stretches on Madrid's clock, "22:24 to 24:00", each once. null when there is none. */
  function gap(list, of) {
    var out = null, seen = {};
    (list || []).forEach(function (g) {
      if (g.day !== of) return;
      out = out || { visitors: 0, hits: 0, known: false, when: [] };
      if (g.visitors != null || g.hits != null) out.known = true;
      out.visitors += g.visitors || 0; out.hits += g.hits || 0;
      var w = hm(g.since, of) + ' to ' + hm(g.until, of);
      if (!seen[w]) { seen[w] = 1; out.when.push({ since: g.since, text: w }); }
    });
    if (out) out.when = out.when.sort(function (a, b) { return a.since - b.since; }).map(function (w) { return w.text; }).join(', ');
    return out;
  }
  window.FootwornClock = { wall: wall, day: day, hm: hm, gap: gap };
})();
