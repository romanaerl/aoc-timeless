/* score.js: the leaderboard rules. Pure functions, no DOM, no network.
 * The browser loads it as a plain script (window.AocScore); tests load it with require().
 *
 * Rules (same as the old PHP page, checked against it on 2020–2025 in tests/score.test.js):
 *   - for each day, take everyone who has the second star;
 *   - Δ = time of star 2 − time of star 1; sort by Δ, a tie goes to the earlier star 2;
 *   - 1st place gets N points, 2nd N − 1, …; N = members of the leaderboard without HAI,
 *     including members with zero stars;
 *   - the year total is the sum over days. Stars are shown for reference only.
 */
(function (root) {
  'use strict';

  const DAY = 86400;

  function displayName(m) {
    return m.name == null || m.name === '' ? '(anonymous user #' + m.id + ')' : m.name;
  }

  // Raw AoC JSON → the compact shape the API serves (the server does the same in Python).
  function fromAoc(raw) {
    const members = Object.values(raw.members || {}).map(m => {
      const days = {};
      for (const [d, lv] of Object.entries(m.completion_day_level || {})) {
        const t1 = lv['1'] ? lv['1'].get_star_ts : null;
        if (t1 == null) continue;
        days[+d] = [t1, lv['2'] ? lv['2'].get_star_ts : null];
      }
      return { id: +m.id, name: m.name == null ? null : String(m.name), stars: +m.stars || 0, aocScore: +m.local_score || 0, days };
    });
    members.sort((a, b) => a.id - b.id);
    return { year: +raw.event, numDays: +raw.num_days || 25, day1: +raw.day1_ts || null, ownerId: +raw.owner_id, members };
  }

  // board: { numDays, hai: [ids], members: [{ id, name, stars, aocScore, days: { d: [t1, t2|null] } }] }
  function score(board, opts) {
    const includeHai = !!(opts && opts.includeHai);
    const hai = new Set((board.hai || []).map(Number));
    const mem = board.members.filter(m => includeHai || !hai.has(m.id));
    const N = mem.length;
    const rows = new Map();
    const byDay = {};
    for (const m of mem) {
      const R = { m, total: 0, stars: 0, days: {}, place: null, aoc: m.aocScore || 0 };
      rows.set(m.id, R);
      for (const [dk, v] of Object.entries(m.days || {})) {
        const d = +dk, t1 = v[0], t2 = v[1] == null ? null : v[1];
        R.stars += t2 != null ? 2 : 1;
        R.days[d] = { t1, t2, place: null, pts: 0, delta: null };
        if (t2 != null) (byDay[d] = byDay[d] || []).push({ m, delta: t2 - t1, t1, t2 });
      }
    }
    for (const [dk, list] of Object.entries(byDay)) {
      list.sort((a, b) => a.delta - b.delta || a.t2 - b.t2 || a.m.id - b.m.id);
      list.forEach((e, i) => {
        e.place = i + 1;
        e.pts = N - i;
        const R = rows.get(e.m.id);
        R.total += e.pts;
        Object.assign(R.days[+dk], { place: e.place, pts: e.pts, delta: e.delta });
      });
    }
    const list = [...rows.values()];
    list.sort((a, b) => b.total - a.total || b.stars - a.stars ||
      displayName(a.m).localeCompare(displayName(b.m)) || a.m.id - b.m.id);
    let pl = 0;
    list.forEach((R, i) => {
      if (i === 0 || R.total !== list[i - 1].total) pl = i + 1;
      R.place = R.total > 0 ? pl : null;
    });
    return { N, rows: list, byDay };
  }

  // Unlock time of a day: AoC opens day d at day1 + (d − 1) days (05:00 UTC in December).
  function unlockTs(board, d) {
    const day1 = board.day1 || Date.UTC(board.year, 11, 1, 5) / 1000;
    return day1 + (d - 1) * DAY;
  }

  // How many days are open at `now` (seconds).
  function openDays(board, now) {
    let n = 0;
    for (let d = 1; d <= board.numDays; d++) if (unlockTs(board, d) <= now) n = d;
    return n;
  }

  // Years the site shows: 2015 … the latest event that has started (a new one from Dec 1, 05:00 UTC).
  function years(now) {
    const t = new Date(now * 1000);
    const y = t.getUTCFullYear();
    const last = now >= Date.UTC(y, 11, 1, 5) / 1000 ? y : y - 1;
    const out = [];
    for (let k = last; k >= 2015; k--) out.push(k);
    return out;
  }

  const api = { score, fromAoc, displayName, unlockTs, openDays, years, DAY };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.AocScore = api;
})(typeof self !== 'undefined' ? self : this);
