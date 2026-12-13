/* What the dashboard has of each site, kept up to date without asking for the whole day again.
   /api/scene and /api/visits give a `last` with each answer, the newest hit in it; asked again
   with it (`since`), they give only what came after. These two add that to the answer before, so
   the village and the visits list are given a whole answer, the same one a full read would give.
   Pure: two answers in, a new one out (an answer kept is never changed: one that is dropped half
   way leaves it as it was). A classic script, no dependencies; test/tally.test.js. */
(function () {
  'use strict';
  var KEEP = 2000;   // visits kept per site: what /api/visits gives at most

  function order(a, b) { return a === b ? 0 : a == null ? -1 : b == null ? 1 : a < b ? -1 : 1; }
  /* Two lists of counts, rows with the same `keys` added up; the busiest first, as the API lists them. */
  function add(was, more, keys, counts) {
    var rows = [], by = new Map();
    was.concat(more).forEach(function (r) {
      var key = JSON.stringify(keys.map(function (k) { return r[k]; })), t = by.get(key);
      if (!t) { by.set(key, t = Object.assign({}, r)); rows.push(t); }
      else counts.forEach(function (c) { t[c] += r[c]; });
    });
    return rows.sort(function (a, b) {
      return b.hits - a.hits || keys.reduce(function (n, k) { return n || order(a[k], b[k]); }, 0);
    });
  }
  function sum(was, more, names) { var o = {}; names.forEach(function (n) { o[n] = was[n] + more[n]; }); return o; }

  function scene(was, more) {
    var hits = ['hits'], a = was.today, b = more.today, i;
    var today = sum(a, b, ['hits', 'visitors', 'events', 'viewsTotal', 'loads', 'engaged']);
    today.pages = add(a.pages, b.pages, ['path'], ['hits', 'loads', 'engaged', 'events']);
    for (i in LISTS) today[i] = add(a[i], b[i], LISTS[i], hits);
    return {
      site: was.site, day: was.day, now: more.now, past: false, last: more.last,
      pages: add(was.pages, more.pages, ['value'], hits), refs: add(was.refs, more.refs, ['value'], hits),
      views: add(was.views, more.views, ['value'], hits),
      events: add(was.events, more.events, ['value'], hits).sort(function (x, y) { return order(x.value, y.value); }),
      today: today, yesterday: more.yesterday || was.yesterday,
      hours: was.hours.map(function (h, n) {
        return { hour: h.hour, today: h.today + more.hours[n].today, yesterday: more.yesterday ? more.hours[n].yesterday : h.yesterday };
      }),
      week: sum(was.week, more.week, ['hits', 'views']),
    };
  }
  var LISTS = { refs: ['ref'], views: ['view'], viewPages: ['path', 'view'], byEvent: ['event'], eventPages: ['path', 'event'], crossings: ['to'] };

  function visits(was, more) {
    return { site: was.site, day: was.day, now: more.now, last: more.last, visits: more.visits.concat(was.visits).slice(0, KEEP) };
  }

  window.FootwornTally = { scene: scene, visits: visits };
})();
