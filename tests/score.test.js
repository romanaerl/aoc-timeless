// node --test tests/
// The new scoring must match the old PHP page point for point on the saved 2020–2025 JSON.
// tests/fixtures/expected-YEAR.json was produced by tools/php_expected.php from advent24/altLeaderboard.php.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const S = require('../web/score.js');

const FIX = path.join(__dirname, 'fixtures');
const load = f => JSON.parse(fs.readFileSync(path.join(FIX, f), 'utf8'));
const hai = load('hai.json');   // HAI per year of the fixture board

for (const year of [2020, 2021, 2022, 2023, 2024, 2025]) {
  const board = Object.assign(S.fromAoc(load('aoc-' + year + '.json')), { hai: hai[year] || [] });
  const exp = load('expected-' + year + '.json');

  for (const [mode, includeHai] of [['hidden', false], ['shown', true]]) {
    test(year + ': same totals and per-day points as PHP, HAI ' + mode, () => {
      const php = exp[mode];
      const r = S.score(board, { includeHai });
      assert.equal(r.N, php.N, 'N');
      const totals = {}, perDay = {};
      for (const R of r.rows) {
        if (R.total > 0) totals[R.m.id] = R.total;
        for (const [d, x] of Object.entries(R.days)) if (x.pts) (perDay[R.m.id] = perDay[R.m.id] || {})[d] = x.pts;
      }
      assert.deepEqual(totals, Object.fromEntries(Object.entries(php.total).map(([k, v]) => [+k, v])));
      const phpPerDay = {};
      for (const [mid, days] of Object.entries(php.perDay)) phpPerDay[+mid] = Object.fromEntries(Object.entries(days).map(([d, p]) => [d, p]));
      assert.deepEqual(perDay, phpPerDay);
    });
  }

  test(year + ': stars from completion data equal AoC stars', () => {
    for (const R of S.score(board, { includeHai: true }).rows) assert.equal(R.stars, R.m.stars, S.displayName(R.m));
  });
}

test('known top 3: 2024 = 428 · 405 · 379, 2025 = 178 · 167 · 166', () => {
  for (const [y, top] of [[2024, [428, 405, 379]], [2025, [178, 167, 166]]]) {
    const b = Object.assign(S.fromAoc(load('aoc-' + y + '.json')), { hai: hai[y] });
    assert.deepEqual(S.score(b).rows.slice(0, 3).map(R => R.total), top);
  }
});

const mk = (members, extra) => Object.assign({ year: 2026, numDays: 12, day1: Date.UTC(2026, 11, 1, 5) / 1000, hai: [], members }, extra);
const M = (id, name, days) => ({ id, name, stars: 0, aocScore: 0, days });

test('smaller Δ wins even if the other member started earlier', () => {
  const r = S.score(mk([M(1, 'early', { 1: [100, 700] }), M(2, 'fast', { 1: [5000, 5100] })]));
  assert.deepEqual(r.rows.map(R => [R.m.name, R.total]), [['fast', 2], ['early', 1]]);
});

test('equal Δ: earlier second star wins', () => {
  const r = S.score(mk([M(1, 'late', { 1: [1000, 1100] }), M(2, 'early', { 1: [500, 600] })]));
  assert.equal(r.byDay[1][0].m.name, 'early');
});

test('a member with zero stars raises N for everyone; HAI does not unless shown', () => {
  const ms = [M(1, 'a', { 1: [0, 10] }), M(2, 'b', { 1: [0, 20] }), M(3, 'idle', {}), M(4, 'bot', { 1: [0, 1] })];
  const hidden = S.score(mk(ms, { hai: [4] }));
  assert.equal(hidden.N, 3);
  assert.deepEqual(hidden.rows.map(R => R.total), [3, 2, 0]);
  const shown = S.score(mk(ms, { hai: [4] }), { includeHai: true });
  assert.equal(shown.N, 4);
  assert.deepEqual(shown.rows.map(R => [R.m.name, R.total]), [['bot', 4], ['a', 3], ['b', 2], ['idle', 0]]);
});

test('equal totals share a place; members without points have no place', () => {
  // N = 3. Day 1: a +3, b +2. Day 2: b +3, a +2. c has only a first star.
  const r = S.score(mk([M(1, 'a', { 1: [0, 10], 2: [0, 50] }), M(2, 'b', { 1: [0, 20], 2: [0, 40] }), M(3, 'c', { 1: [0, null] })]));
  assert.deepEqual(r.rows.map(R => [R.m.name, R.total, R.place]), [['a', 5, 1], ['b', 5, 1], ['c', 0, null]]);
});

test('first star only counts as one star and gives no points', () => {
  const r = S.score(mk([M(1, 'half', { 3: [100, null] })]));
  assert.equal(r.rows[0].stars, 1);
  assert.equal(r.rows[0].total, 0);
  assert.equal(r.byDay[3], undefined);
});

test('anonymous members get a readable name', () => {
  assert.equal(S.displayName({ id: 42, name: null }), '(anonymous user #42)');
});

test('open days and year list follow 05:00 UTC unlocks', () => {
  const b = mk([]);
  assert.equal(S.openDays(b, Date.UTC(2026, 10, 30) / 1000), 0);
  assert.equal(S.openDays(b, Date.UTC(2026, 11, 1, 5) / 1000), 1);
  assert.equal(S.openDays(b, Date.UTC(2026, 11, 7, 4, 59) / 1000), 6);
  assert.equal(S.openDays(b, Date.UTC(2027, 0, 1) / 1000), 12);
  assert.equal(S.years(Date.UTC(2026, 10, 29) / 1000)[0], 2025);
  assert.equal(S.years(Date.UTC(2026, 11, 1, 5) / 1000)[0], 2026);
  assert.equal(S.years(Date.UTC(2026, 11, 1, 5) / 1000).at(-1), 2015);
});
