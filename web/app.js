/* app.js: the home page (/) and a leaderboard page (/<id>/).
 * Data comes from /api, points are computed by score.js, everything renders here.
 * On a leaderboard page the view lives in the URL hash (#2025/day/5/hai) so it can be shared. */
(() => {
  'use strict';
  const S = window.AocScore;
  const $ = id => document.getElementById(id);
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const LINK_RE = /\/private\/view\/(\d{1,12})(?:\.json)?\/?\?(?:[^#\s]*&)?view_key=[A-Za-z0-9_-]{4,128}/;
  const ls = {
    get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } },
    set(k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* private mode */ } },
  };

  // ───── leaderboards this browser opened, listed at the top of the home page ─────
  // Kept only in this browser (localStorage, not a cookie) and never sent anywhere; «forget» clears it.
  const RECENT = 'aoc:recent', RECENT_MAX = 5;
  // a private leaderboard's number is its owner's member id
  const ownerName = (b, data) => { const o = data && Array.isArray(data.members) ? data.members.find(x => x.id === b) : null; return o ? S.displayName(o) : null; };
  function recentList() {
    const r = ls.get(RECENT);
    if (Array.isArray(r)) return r.filter(e => e && Number.isInteger(e.b));
    // no list yet: the leaderboards this browser already keeps data for, newest first
    const found = {};
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const mm = (localStorage.key(i) || '').match(/^aoc:(\d{1,12}):board:\d{4}$/);
        if (!mm) continue;
        const b = +mm[1], c = ls.get(mm[0]), at = c && c.receivedAt ? c.receivedAt * 1000 : 0;
        if (!found[b] || at > found[b].at) found[b] = { b, at, owner: ownerName(b, c && c.data) || (found[b] && found[b].owner) || null };
      }
    } catch (e) { /* private mode */ }
    return Object.values(found).sort((x, y) => y.at - x.at).slice(0, RECENT_MAX);
  }
  function remember(b, fields) {
    const list = recentList(), old = list.find(e => e.b === b) || {};
    ls.set(RECENT, [Object.assign({}, old, fields, { b, at: Date.now() })].concat(list.filter(e => e.b !== b)).slice(0, RECENT_MAX));
  }
  async function getJSON(url, init) {
    const r = await fetch(url, Object.assign({ cache: 'no-store' }, init || {}));
    let body = null;
    try { body = await r.json(); } catch (e) { /* not JSON */ }
    return { ok: r.ok, status: r.status, body };
  }
  const postJSON = (url, data, token, method) => getJSON(url, {
    method: method || 'POST',
    headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { Authorization: 'Bearer ' + token } : {}),
    body: JSON.stringify(data),
  });

  // ───── counting (GoatCounter) ─────
  // count.js counts the page view by itself; every action here is an event. Event names are made of fixed
  // words, years, day numbers, HTTP statuses and the board number only: never a link, key, token, cookie or name.
  let gcWhere = 'home';
  const gcWaiting = [];
  function track(path, how) {
    const title = gcWhere + (how ? ' · ' + how : '');
    const send = () => { try { window.goatcounter.count({ path, title, event: true }); } catch (e) { /* counting never breaks the page */ } };
    if (window.goatcounter && window.goatcounter.count) return send();
    if (gcWaiting.push(send) === 1 && $('gc')) $('gc').addEventListener('load', () => gcWaiting.splice(0).forEach(f => f()));
  }
  // every link (and the cookie help): its data-gc name, else its address without query or hash
  document.addEventListener('click', ev => {
    const a = ev.target.closest && ev.target.closest('a[href], summary[data-gc]');
    if (!a) return;
    if (a.dataset.gc) track(a.dataset.gc);
    else if (a.host === location.host) track('nav: ' + a.pathname);
    else track('out: ' + a.hostname);
  }, true);

  const m = location.pathname.match(/^\/(\d{1,12})\/?$/);
  if (!m) return homePage();
  boardPage(+m[1]);

  // ════════════════ home page ════════════════
  function homePage() {
    $('home').hidden = false;
    document.title = 'Timeless leaderboard for Advent of Code';
    const form = $('h-make'), inp = $('h-link'), btn = $('h-btn'), msg = $('h-msg');
    const host = location.host;
    // the gallery under «what you get»: one screenshot, four buttons
    const shots = document.querySelectorAll('.g-tabs [data-shot]'), gImg = $('g-img');
    shots.forEach(b => b.addEventListener('click', () => {
      shots.forEach(x => x.setAttribute('aria-pressed', String(x === b)));
      gImg.src = $('g-link').href = '/shots/' + b.dataset.shot + '.webp';
      gImg.alt = b.dataset.alt;
      $('g-cap').textContent = b.dataset.cap;
      track('gallery: ' + b.dataset.shot);
    }));
    // once the first screenshot is in, fetch the others so switching is instant
    gImg.addEventListener('load', () => shots.forEach(b => { new Image().src = '/shots/' + b.dataset.shot + '.webp'; }), { once: true });
    // leaderboards opened in this browser before: one click back
    const recent = recentList(), rbox = $('h-recent');
    if (recent.length) {
      rbox.innerHTML = '<span class="muted">You recently opened</span>'
        + recent.map(e => '<a class="rc" href="/' + e.b + '/" data-gc="nav: recent board">'
          + (e.owner ? esc(e.owner) + '’s leaderboard' : 'leaderboard') + ' <span class="muted">' + e.b + '</span>'
          + (e.me ? ' <span class="tag me">you: ' + esc(e.me) + '</span>' : '') + '</a>').join('')
        + '<button class="switch forget" type="button" id="h-forget" title="clear this list in this browser">forget</button>';
      rbox.hidden = false;
      $('h-forget').addEventListener('click', () => { ls.set(RECENT, []); rbox.hidden = true; track('recent: forget'); });
    }
    // the button at the bottom: back up to the form, ready to paste
    document.querySelector('.cta-again a').addEventListener('click', ev => {
      ev.preventDefault();
      $('make').scrollIntoView({ behavior: 'smooth', block: 'start' });
      inp.focus({ preventScroll: true });
      if (location.hash !== '#make') history.replaceState(null, '', '#make');
    });
    form.addEventListener('submit', async ev => {
      ev.preventDefault();
      const link = inp.value.trim();
      if (!LINK_RE.test(link)) {
        track('make: not a read-only link');
        msg.innerHTML = '<span class="err">Paste the whole read-only link: it contains <code>/private/view/&lt;number&gt;?view_key=…</code></span>';
        return;
      }
      btn.disabled = true;
      msg.textContent = 'checking with Advent of Code…';
      try {
        const r = await postJSON('/api/boards', { link });
        if (!r.ok) {
          track('make: refused ' + r.status, 'board ' + link.match(LINK_RE)[1]);
          msg.innerHTML = '<span class="err">' + esc((r.body && r.body.error) || 'Something went wrong (HTTP ' + r.status + ').') + '</span>';
          return;
        }
        const a = r.body;
        track(a.manageToken ? 'make: new page' : 'make: page already here', 'board ' + a.board);
        inp.value = '';
        const pageLine = 'Its page: <a href="' + esc(a.url) + '" data-gc="make: open the new page">' + esc(host + a.url) + '</a>';
        if (a.manageToken) {
          msg.innerHTML = '<div class="h-ok"><b>✓ Leaderboard ' + a.board + ' is ready</b>, ' + a.members + ' members.<br>'
            + pageLine + '. Share this address with your group.<div id="h-manage-box"></div></div>';
          showManage(a, a.manageToken);
        } else {
          msg.innerHTML = '<div class="h-ok"><b>✓ Leaderboard ' + a.board + ' was already here</b>; its key is updated, ' + a.members + ' members.<br>'
            + pageLine + '.<div id="h-manage-box">'
            + (a.claim ? '<br>Lost your manage link? <button class="switch" type="button" id="h-claim">give me a new manage link</button> <span class="muted">(within 10 minutes; the old link stops working)</span>' : '')
            + '</div></div>';
          if (a.claim) $('h-claim').addEventListener('click', async () => {
            const c = await postJSON('/api/b/' + a.board + '/claim', { claim: a.claim }).catch(() => null);
            track(c && c.ok ? 'claim: new manage link' : 'claim: failed ' + (c ? c.status : 'offline'), 'board ' + a.board);
            if (c && c.ok) showManage(a, c.body.manageToken);
            else $('h-manage-box').innerHTML = '<br><span class="err">' + esc((c && c.body && c.body.error) || 'Our server is not responding.') + '</span>';
          });
        }
      } catch (e) {
        track('make: server down');
        msg.innerHTML = '<span class="err">Our server is not responding. Try again in a few minutes.</span>';
      } finally {
        btn.disabled = false;
      }
    });

    function showManage(a, token) {
      const manage = location.origin + a.url + '#manage=' + token;
      ls.set('aoc:' + a.board + ':manage', token);
      $('h-manage-box').innerHTML = '<br><span class="secret">Your manage link, keep it to yourself.</span> It lets you mark HAI members and replace the key. It is shown only once:<br>'
        + '<code id="h-manage">' + esc(manage) + '</code> <button class="tbtn" type="button" id="h-copy">copy</button>';
      $('h-copy').addEventListener('click', () => {
        track('make: copy manage link', 'board ' + a.board);
        if (navigator.clipboard) navigator.clipboard.writeText(manage).then(() => { $('h-copy').textContent = 'copied ✓'; }, () => { /* select and copy by hand */ });
      });
    }
  }

  // ════════════════ a leaderboard ════════════════
  function boardPage(BOARD) {
    $('app').hidden = false;
    gcWhere = 'board ' + BOARD;
    const API = '/api/b/' + BOARD;
    const K = k => 'aoc:' + BOARD + ':' + k;
    const STALE = 15 * 60;                // data older than this (server clock) gets a banner
    const REFRESH_MS = 5 * 60 * 1000;     // an open tab asks our server again every 5 minutes

    const state = {
      years: S.years(Date.now() / 1000),
      year: null, view: 'board', day: null, hai: false,
      me: ls.get(K('me')),
      boards: {},          // year → { data, receivedAt, offline, loadedAt }
      overview: null,
      skew: 0,             // server clock − local clock, seconds
      thanksYear: null,
      missing: false,      // no such board on this site
      manage: null,        // manage token, when it checks out
      manageOpen: false,
    };
    const serverNow = () => Date.now() / 1000 + state.skew;

    // ───── formatting (times in the viewer's timezone) ─────
    const p2 = n => String(n).padStart(2, '0');
    const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const loc = ts => new Date(ts * 1000);
    const hm = ts => { const t = loc(ts); return p2(t.getHours()) + ':' + p2(t.getMinutes()); };
    const dateTime = ts => { const t = loc(ts); return MON[t.getMonth()] + ' ' + p2(t.getDate()) + ' ' + hm(ts); };
    const fmtT = ts => { const t = loc(ts); return MON[t.getMonth()] + ' ' + p2(t.getDate()) + ' ' + p2(t.getHours()) + ':' + p2(t.getMinutes()) + ':' + p2(t.getSeconds()); };
    const fmtD = s => { const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), mi = Math.floor(s % 3600 / 60), se = Math.floor(s % 60); const t = p2(h) + ':' + p2(mi) + ':' + p2(se); return d ? d + 'd ' + t : t; };
    const fmtAge = s => { s = Math.max(0, s); const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), mi = Math.floor(s % 3600 / 60); return d ? d + 'd ' + h + 'h' : h ? h + 'h ' + p2(mi) + 'm' : mi + ' min'; };
    const tz = (() => { const o = -new Date().getTimezoneOffset(), a = Math.abs(o); return 'UTC' + (o >= 0 ? '+' : '−') + p2(Math.floor(a / 60)) + (a % 60 ? ':' + p2(a % 60) : ''); })();
    const nm = S.displayName;
    const nameHtml = (mm, B) => (mm.name == null || mm.name === '' ? '<span class="anon">' + esc(nm(mm)) + '</span>' : esc(mm.name))
      + (B.hai.includes(mm.id) ? '<span class="tag hai" title="solves mostly with AI">HAI</span>' : '')
      + (mm.id === state.me ? '<span class="tag me">me</span>' : '');
    const boardUrl = y => 'https://adventofcode.com/' + y + '/leaderboard/private/view/' + BOARD;

    // ───── data ─────
    async function loadYears() {
      try {
        const r = await getJSON(API);
        if (r.status === 404) { state.missing = true; return; }
        if (r.ok && r.body && Array.isArray(r.body.years)) {
          state.years = r.body.years;
          state.skew = r.body.serverTime - Date.now() / 1000;
        }
      } catch (e) { /* the board request will report the server being down */ }
    }

    // the home page lists this leaderboard as recently opened (this browser only)
    function noteVisit(d) {
      d = d || (state.boards[state.year] && state.boards[state.year].data);
      if (!d || state.missing) return;
      try {
        const f = {}, owner = ownerName(BOARD, d), me = state.me != null && (d.members || []).find(x => x.id === state.me);
        if (owner) f.owner = owner;
        if (me || state.me == null) f.me = me ? S.displayName(me) : null;
        remember(BOARD, f);
      } catch (e) { /* remembering never breaks the board */ }
    }

    const inflight = {};
    function loadBoard(year) {
      if (state.missing) return Promise.resolve();
      if (inflight[year]) return inflight[year];
      inflight[year] = (async () => {
        try {
          const r = await getJSON(API + '/' + year);
          if (r.status === 404 && r.body && r.body.board) { state.missing = true; return; }
          if (!r.ok || !r.body || !Array.isArray(r.body.members)) throw new Error('HTTP ' + r.status);
          const d = r.body;
          state.skew = d.serverTime - Date.now() / 1000;
          state.boards[year] = { data: d, receivedAt: d.serverTime, offline: false, loadedAt: Date.now() };
          if (d.fetchedAt) ls.set(K('board:' + year), { data: d, receivedAt: d.serverTime });
          noteVisit(d);
        } catch (e) {
          const prev = state.boards[year] && state.boards[year].data ? state.boards[year] : ls.get(K('board:' + year));
          state.boards[year] = { data: prev ? prev.data : null, receivedAt: prev ? prev.receivedAt : null, offline: true, loadedAt: Date.now() };
        } finally {
          delete inflight[year];
          if (year === state.year) render();
        }
      })();
      return inflight[year];
    }

    async function loadOverview() {
      try {
        const r = await getJSON(API + '/overview');
        if (r.ok && r.body) { state.overview = r.body; state.skew = r.body.serverTime - Date.now() / 1000; }
      } catch (e) { /* keep what we had */ }
      if (state.view === 'years') render();
    }

    function boardOf(year, data) {
      data = data || (state.boards[year] && state.boards[year].data);
      if (!data) return null;
      const B = { year, numDays: data.numDays, day1: data.day1, hai: (data.hai || []).map(Number), members: data.members || [] };
      B.open = S.openDays(B, serverNow());
      return B;
    }

    // null when the data is fresh; otherwise what is wrong
    function staleInfo(e) {
      if (!e) return null;
      if (e.offline) return { kind: 'offline' };
      const d = e.data;
      if (!d.fetchedAt) return { kind: d.problem || 'unknown', nodata: true };
      if (d.serverTime - d.fetchedAt <= STALE) return null;
      return { kind: d.problem || 'unknown' };
    }

    // ───── banner ─────
    function donateHtml() {
      const u = boardUrl(state.year);
      return '<div class="donate">Are you on <a href="' + u + '" target="_blank" rel="noopener" data-gc="out: aoc leaderboard (cookie form)">leaderboard ' + BOARD + '</a>? Paste your Advent of Code session cookie and the board comes back right away.'
        + '<form id="p-donate" autocomplete="off"><input id="p-donate-in" type="password" placeholder="session cookie" aria-label="Advent of Code session cookie" spellcheck="false" autocomplete="off"><button type="submit" id="p-donate-btn">Load</button></form>'
        + '<div class="d-msg" id="p-donate-msg" aria-live="polite"></div>'
        + '<details><summary data-gc="donate: how to find the cookie">How do I find my cookie?</summary><ol>'
        + '<li>Log in at adventofcode.com and open <a href="' + u + '" target="_blank" rel="noopener" data-gc="out: aoc leaderboard (cookie help)">the leaderboard</a>. If you can see it, your cookie will work.</li>'
        + '<li>Open DevTools: F12, or ⌥⌘I on a Mac.</li>'
        + '<li>Chrome and Edge: Application → Cookies. Firefox and Safari: Storage → Cookies. Pick https://adventofcode.com.</li>'
        + '<li>Copy the value of <code>session</code> and paste it here.</li></ol>'
        + '<div class="d-note">The cookie opens your AoC account. We use it only to read this leaderboard, never show or log it, and delete it as soon as the owner renews access.</div></details></div>';
    }

    function bannerHtml() {
      const e = state.boards[state.year], s = staleInfo(e);
      if (!s) return state.thanksYear === state.year
        ? '<div class="stale-banner thanks"><b>✓ Thanks, the board is back.</b> Your cookie is used only to read this leaderboard and will be deleted as soon as the owner renews access.</div>' : '';
      const d = e.data;
      if (s.kind === 'offline') return d
        ? '<div class="stale-banner"><b>⚠ Server is not responding.</b> Showing the last copy this browser received'
          + (d.fetchedAt ? ': AoC data from ' + dateTime(d.fetchedAt) + ', <span data-age="' + d.fetchedAt + '"></span> ago' : '') + '. Try again in a few minutes.</div>'
        : '<div class="stale-banner"><b>⚠ Server is not responding</b> and this browser has no saved copy of ' + state.year + '. Try again in a few minutes.</div>';
      const head = s.nodata ? '⚠ No data yet.' : '⚠ Data is stale.';
      const when = s.nodata ? 'Nothing for ' + state.year + ' has been loaded so far.' : 'Last updated ' + dateTime(d.fetchedAt) + ', <span data-age="' + d.fetchedAt + '"></span> ago.';
      if (s.kind === 'missing') return '<div class="stale-banner soft">Advent of Code has no leaderboard data for ' + state.year + '.</div>';
      if (s.kind === 'aoc') return '<div class="stale-banner soft"><b>' + head + '</b> ' + when + '<br>adventofcode.com is not responding. Retrying every 15 minutes, nothing to do.</div>';
      if (s.kind === 'access') return '<div class="stale-banner"><b>' + head + '</b> ' + when
        + '<br>Our read-only access to this leaderboard stopped working, probably because its owner made a new read-only link. <b>The owner can paste the new link on the <a href="/#make" data-gc="nav: make page (access banner)">home page</a></b> to bring the board back.'
        + (d.donate ? donateHtml() : '') + '</div>';
      return '<div class="stale-banner"><b>' + head + '</b> ' + when + '</div>';
    }

    // ───── status line ─────
    function statusHtml(B, sc) {
      const e = state.boards[state.year], d = e && e.data, s = staleInfo(e), parts = [];
      if (!e) parts.push('<span>loading…</span>');
      else if (e.offline) parts.push('<span class="warn">⚠ server not responding' + (d ? ' · saved copy' : '') + '</span>');
      else if (s && !s.nodata) {
        parts.push('<span class="warn">⚠ data from ' + hm(d.fetchedAt) + ', <span data-age="' + d.fetchedAt + '"></span> ago</span>');
        parts.push((d.problem === 'aoc' ? 'AoC not responding' : d.problem === 'access' ? 'AoC rejected our access' : 'last fetch failed') + ' · retry at ' + hm(d.nextFetchAt));
      } else if (s) parts.push('<span class="warn">⚠ no data yet</span>');
      else {
        parts.push('<span class="ok">● synced ' + hm(d.fetchedAt) + '</span>');
        parts.push('next fetch ≥ ' + hm(d.nextFetchAt) + ', on demand');
      }
      if (B && B.members.length) {
        parts.push(B.members.length + ' on leaderboard · N = ' + sc.N);
        let days = B.numDays + ' days';
        if (B.open < B.numDays) days += ' · day ' + (B.open + 1) + ' in <span data-until="' + S.unlockTs(B, B.open + 1) + '"></span>';
        parts.push(days);
        parts.push('<button class="switch" type="button" id="p-hai" aria-pressed="' + state.hai + '">'
          + (B.hai.length ? (state.hai ? 'HAI shown' : 'HAI hidden (' + B.hai.length + ')') : 'no HAI') + '</button>');
      }
      parts.push('times: ' + tz);
      if (state.manage) parts.push('<button class="switch" type="button" id="p-mtoggle" aria-pressed="' + state.manageOpen + '">manage</button>');
      return parts.map(x => '<span>' + x + '</span>').join('');
    }

    // ───── manage panel (owner, with the manage link) ─────
    function manageHtml(B) {
      if (!state.manage || !state.manageOpen) return '';
      let h = '<section class="manage" aria-label="Manage this leaderboard"><h2>manage leaderboard ' + BOARD + ' <span class="muted">(only with your manage link)</span></h2>';
      if (B && B.members.length) {
        const ms = B.members.slice().sort((a, b) => nm(a).localeCompare(nm(b)));
        h += '<div>HAI (heavy AI) in ' + B.year + ': members who solve mostly with AI. Hidden by default, not counted in N.</div><form id="m-hai"><div class="hai-list">'
          + ms.map(mm => '<label><input type="checkbox" value="' + mm.id + '"' + (B.hai.includes(mm.id) ? ' checked' : '') + '> ' + esc(nm(mm)) + '</label>').join('')
          + '</div><button class="btn" type="submit">save HAI for ' + B.year + '</button></form>';
      }
      h += '<div style="margin-top:8px">Replace the key: paste a fresh read-only link.</div><form id="m-key" autocomplete="off"><input type="url" id="m-link" spellcheck="false" placeholder="https://adventofcode.com/…/private/view/' + BOARD + '?view_key=…" aria-label="New read-only link"><button class="btn" type="submit">replace</button></form>';
      h += '<div class="m-msg" id="m-msg" aria-live="polite"></div><button class="tbtn" type="button" id="m-forget">forget the manage link on this device</button></section>';
      return h;
    }

    // ───── board ─────
    function renderBoard(B, sc) {
      const days = Array.from({ length: B.numDays }, (_, i) => i + 1);
      let h = '<div class="board-wrap"><table class="board"><thead><tr><th class="c-pl">#</th><th class="c-nm">member</th><th class="c-sc">score</th><th class="c-st">★</th>';
      h += days.map(d => '<th><button class="dbtn' + (state.day === d ? ' on' : '') + '" data-day="' + d + '"'
        + (d > B.open ? ' disabled title="unlocks ' + dateTime(S.unlockTs(B, d)) + '"' : ' title="day ' + d + ' breakdown"') + '>' + d + '</button></th>').join('');
      h += '<th class="c-aoc" title="regular AoC local score, for comparison">AoC</th></tr></thead><tbody>';
      for (const R of sc.rows) {
        const cls = [R.m.id === state.me ? 'me' : '', R.total ? '' : 'zero'].join(' ').trim();
        h += '<tr' + (cls ? ' class="' + cls + '"' : '') + '><td class="c-pl">' + (R.place == null ? '—' : R.place) + '</td>'
          + '<td class="c-nm"><button class="nm-btn" data-me="' + R.m.id + '" title="' + (R.m.id === state.me ? 'unmark' : 'mark as me') + '">' + nameHtml(R.m, B) + '</button></td>'
          + '<td class="c-sc">' + R.total + '</td><td class="c-st">' + R.stars + '</td>';
        for (const d of days) {
          const x = R.days[d], sel = state.day === d ? ' sel' : '', dd = ' data-day="' + d + '"';   // any cell of an open day opens that day, like its number on top
          if (d > B.open) h += '<td class="dc lock' + sel + '">·</td>';
          else if (x && x.pts) h += '<td class="dc ' + (x.place === 1 ? 'p1' : 'pts') + sel + '"' + dd + ' style="--a:' + (0.12 + 0.55 * x.pts / sc.N).toFixed(2) + '" title="day ' + d + ' · place ' + x.place + ' · +' + x.pts + ' · Δ ' + fmtD(x.delta) + '">' + x.place + '</td>';
          else if (x) h += '<td class="dc half' + sel + '"' + dd + ' title="day ' + d + ' · first star only">◦</td>';
          else h += '<td class="dc none' + sel + '"' + dd + ' title="day ' + d + '">·</td>';
        }
        h += '<td class="c-aoc">' + (R.aoc || 0) + '</td></tr>';
      }
      h += '</tbody></table></div>';
      h += '<div class="legend-grid"><span><i style="background:var(--gold)"></i>1st place of the day</span><span><i style="background:rgb(95 224 138 / .55)"></i>brighter = more points; number = place</span><span><i style="border:1px solid var(--silver)"></i>◦ first star only</span><span>click a day or any cell for that day’s breakdown · AoC = regular AoC local score, for comparison</span></div>';
      if (state.day && state.day <= B.open) h += renderDay(B, sc, state.day);
      return h;
    }

    function renderDay(B, sc, d) {
      const list = sc.byDay[d] || [];
      const lo = Math.log10(5), hi = Math.log10(7 * 86400);
      const pos = s => Math.max(0.02, Math.min(1, (Math.log10(Math.max(5, s)) - lo) / (hi - lo)));
      const ticks = [[10, '10s'], [60, '1m'], [600, '10m'], [3600, '1h'], [86400, '1d']];
      const med = list.length ? list[Math.floor((list.length - 1) / 2)].delta : 0;
      let h = '<section class="daypanel" aria-label="Day ' + d + ' breakdown"><h2>day ' + d + ' · ' + B.year + '</h2>';
      h += '<div class="dp-meta">' + list.length + ' solved part 2 · median Δ ' + (list.length ? fmtD(med) : '—') + ' · <a href="https://adventofcode.com/' + B.year + '/day/' + d + '" target="_blank" rel="noopener" data-gc="out: puzzle">puzzle ↗</a> · <button class="tbtn" data-day="0">close ✕</button></div>';
      h += '<div class="dp-wrap"><div class="dp-grid"><span class="dp-h" style="text-align:right">#</span><span class="dp-h">member</span><span class="dp-h" style="text-align:right">pts</span><div class="scale">'
        + ticks.map(([s, t]) => '<span style="left:' + (pos(s) * 100).toFixed(1) + '%">' + t + '</span>').join('')
        + '</div><span class="dp-h" style="text-align:right">Δ ★1 → ★2</span><span class="dp-h" style="text-align:right">★2</span>';
      for (const e of list) {
        h += '<span class="dp-pl">' + e.place + '</span><span>' + nameHtml(e.m, B) + '</span><span class="dp-pts">+' + e.pts + '</span>';
        h += '<div class="track">' + ticks.map(([s]) => '<i class="gl" style="left:' + (pos(s) * 100).toFixed(1) + '%"></i>').join('') + '<i class="bar" style="width:' + (pos(e.delta) * 100).toFixed(1) + '%"></i></div>';
        h += '<span class="dp-dt">' + fmtD(e.delta) + '</span><span class="dp-t2">' + fmtT(e.t2) + '</span>';
      }
      h += '</div></div>';
      const rest = sc.rows.filter(R => R.days[d] && R.days[d].t2 == null).map(R => nameHtml(R.m, B));
      if (rest.length) h += '<div class="dp-rest">first star only: ' + rest.join(', ') + '</div>';
      if (!list.length) h += '<div class="dp-rest">nobody has solved part 2 yet</div>';
      return h + '<div class="dp-rest small">The Δ scale is logarithmic, so 10 seconds and 10 hours fit on one bar.</div></section>';
    }

    // ───── race chart ─────
    function renderRace(B, sc) {
      const D = B.open;
      if (!D) return '<div class="empty">No days are open yet.</div>';
      const W = 900, H = 320, L = 44, Rp = 150, T = 14, Bt = 30;
      const base = S.score(B, { includeHai: false }).rows.filter(R => R.total > 0).slice(0, 3).map(R => R.m.id);
      const colorOf = id => { const i = base.indexOf(id); return i >= 0 ? ['var(--s1)', 'var(--s2)', 'var(--s3)'][i] : null; };
      const series = sc.rows.map(R => {
        const c = [0]; let acc = 0;
        for (let d = 1; d <= D; d++) { acc += (R.days[d] && R.days[d].pts) || 0; c.push(acc); }
        return { R, c };
      });
      const max = Math.max(10, ...series.map(s => s.c[D]));
      const step = [5, 10, 20, 25, 50, 100, 200, 250, 500].find(s => max / s <= 5) || 1000;
      const top = Math.ceil(max / step) * step;
      const x = d => L + (W - L - Rp) * d / D, y = v => T + (H - T - Bt) * (1 - v / top);
      const hl = series.filter(s => colorOf(s.R.m.id) || s.R.m.id === state.me || (state.hai && B.hai.includes(s.R.m.id)));
      const style = s => colorOf(s.R.m.id) ? { c: colorOf(s.R.m.id), dash: '' } : (s.R.m.id === state.me ? { c: 'var(--fg)', dash: '6 4' } : { c: 'var(--amber)', dash: '2 3' });
      let g = '';
      for (let v = 0; v <= top; v += step) g += '<line class="r-grid" x1="' + L + '" x2="' + (W - Rp) + '" y1="' + y(v) + '" y2="' + y(v) + '"/><text class="r-ax" x="' + (L - 8) + '" y="' + (y(v) + 3.5) + '" text-anchor="end">' + v + '</text>';
      const every = D > 14 ? 2 : 1;
      for (let d = 1; d <= D; d++) if (every === 1 || d % every === 1 || d === D) g += '<text class="r-ax" x="' + x(d) + '" y="' + (H - 10) + '" text-anchor="middle">' + d + '</text>';
      g += '<text class="r-ax" x="' + (W - Rp + 8) + '" y="' + (H - 10) + '">day</text>';
      const path = s => s.c.map((v, d) => (d ? 'L' : 'M') + x(d).toFixed(1) + ',' + y(v).toFixed(1)).join('');
      for (const s of series) if (!hl.includes(s)) g += '<path d="' + path(s) + '" fill="none" stroke="var(--mute)" stroke-width="1" opacity=".55"/>';
      for (const s of hl) { const st = style(s); g += '<path d="' + path(s) + '" fill="none" stroke="' + st.c + '" stroke-width="2" stroke-dasharray="' + st.dash + '" stroke-linejoin="round"/><circle cx="' + x(D) + '" cy="' + y(s.c[D]) + '" r="3.5" fill="' + st.c + '" stroke="var(--ink)" stroke-width="2"/>'; }
      const labs = hl.map(s => ({ s, y: y(s.c[D]) })).sort((a, b) => a.y - b.y);
      for (let i = 1; i < labs.length; i++) if (labs[i].y - labs[i - 1].y < 13) labs[i].y = labs[i - 1].y + 13;
      for (const l of labs) g += '<text class="r-lab" x="' + (x(D) + 9) + '" y="' + (l.y + 4) + '">' + esc(nm(l.s.R.m).slice(0, 15)) + ' ' + l.s.c[D] + '</text>';
      g += '<line class="r-cross" id="r-cross" x1="0" x2="0" y1="' + T + '" y2="' + (H - Bt) + '" visibility="hidden"/>';
      g += '<rect id="r-hit" x="' + L + '" y="' + T + '" width="' + (W - L - Rp) + '" height="' + (H - T - Bt) + '" fill="transparent"/>';
      const legend = hl.map(s => { const st = style(s); return '<span><i style="border-top-color:' + st.c + ';border-top-style:' + (st.dash ? 'dashed' : 'solid') + '"></i>' + esc(nm(s.R.m)) + (s.R.m.id === state.me ? ' (me)' : '') + '</span>'; }).join('') + '<span><i style="border-top-color:var(--mute)"></i>others</span>';
      setTimeout(() => wireRace(hl, x, D, L, W, Rp), 0);
      return '<div class="r-legend">' + legend + '</div><div class="race-wrap" id="r-wrap"><svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Running score by day, ' + B.year + '">' + g + '</svg><div class="r-tip" id="r-tip" hidden></div></div>'
        + '<div class="dp-rest small">Running total after each day. Colored: the year’s top 3 (HAI excluded); dashed white: you' + (state.hai ? '; dotted amber: HAI' : '') + '.</div>';
    }
    function wireRace(hl, x, D, L, W, Rp) {
      const svg = document.querySelector('#r-wrap svg'), hit = $('r-hit'), cross = $('r-cross'), tip = $('r-tip'), wrap = $('r-wrap');
      if (!svg || !hit) return;
      const move = ev => {
        const pt = svg.createSVGPoint(); pt.x = ev.clientX; pt.y = ev.clientY;
        const p = pt.matrixTransform(svg.getScreenCTM().inverse());
        const d = Math.max(1, Math.min(D, Math.round((p.x - L) / (W - L - Rp) * D)));
        cross.setAttribute('x1', x(d)); cross.setAttribute('x2', x(d)); cross.setAttribute('visibility', 'visible');
        const rows = hl.map(s => [nm(s.R.m), s.c[d]]).sort((a, b) => b[1] - a[1]);
        tip.innerHTML = '<b>day ' + d + '</b><br>' + rows.map(r => esc(r[0]) + ' · ' + r[1]).join('<br>');
        tip.hidden = false;
        const wb = wrap.getBoundingClientRect();
        let left = ev.clientX - wb.left + wrap.scrollLeft + 14; if (left > wrap.scrollWidth - 190) left -= 210;
        tip.style.left = left + 'px'; tip.style.top = (ev.clientY - wb.top + 10) + 'px';
      };
      hit.addEventListener('mousemove', move);
      hit.addEventListener('mouseleave', () => { cross.setAttribute('visibility', 'hidden'); tip.hidden = true; });
    }

    // ───── all years (cache only: never makes the server fetch) ─────
    function renderYears() {
      const ov = state.overview;
      if (!ov) return '<div class="empty">loading…</div>';
      let h = '<div class="board-wrap"><table class="board"><thead><tr><th>year</th><th class="c-pl">days</th><th class="c-pl">members</th><th style="padding-left:14px">1</th><th>2</th><th>3</th><th>me</th><th>cached</th></tr></thead><tbody>';
      for (const y of state.years) {
        const data = ov.years[String(y)];
        h += '<tr' + (y === state.year ? ' class="me"' : '') + '><td><button class="tbtn" data-year="' + y + '" data-goboard="1">' + y + '</button></td>';
        if (!data) { h += '<td colspan="7" class="muted">not loaded yet: open the year to fetch it</td></tr>'; continue; }
        const B = boardOf(y, data), sc = S.score(B, { includeHai: false }), top = sc.rows.filter(R => R.total > 0);
        const me = sc.rows.find(R => R.m.id === state.me);
        const cell = (R, c) => R ? '<span style="color:' + c + '">●</span> ' + nameHtml(R.m, B) + ' <span class="muted">' + R.total + '</span>' : '<span class="muted">—</span>';
        h += '<td class="c-pl">' + B.open + (B.open < B.numDays ? '/' + B.numDays : '') + '</td><td class="c-pl">' + B.members.length + '</td>';
        h += '<td style="padding-left:14px">' + cell(top[0], 'var(--gold)') + '</td><td>' + cell(top[1], 'var(--silver)') + '</td><td>' + cell(top[2], 'var(--bronze)') + '</td>';
        h += '<td>' + (me && me.place ? '#' + me.place + ' · ' + me.total : '<span class="muted">—</span>') + '</td>';
        h += '<td class="muted">' + dateTime(data.fetchedAt) + '</td></tr>';
      }
      return h + '</tbody></table></div><div class="dp-rest small">Built from the server’s cache only. A year is refreshed from AoC at most every 15 minutes, and only when someone opens it.</div>';
    }

    // ───── render ─────
    // what a visitor was shown (a stale banner, a board that is not here): counted once per page load
    const shown = new Set();
    function seen(what, how) {
      const k = what + '|' + (how || '');
      if (!shown.has(k)) { shown.add(k); track('shown: ' + what, how); }
    }

    let lastBanner = null, lastMain = null, lastManage = null;
    function render() {
      const y = state.year;
      $('p-board').textContent = BOARD;
      const a = $('p-aoc'); a.href = boardUrl(y || state.years[0]); a.textContent = BOARD;
      if (state.missing) {
        $('p-year').textContent = '…';
        ['p-years', 'p-views', 'p-status', 'p-banner', 'p-manage'].forEach(id => { $(id).innerHTML = ''; });
        $('p-main').innerHTML = '<div class="stale-banner soft"><b>Leaderboard ' + BOARD + ' is not on this site yet.</b><br>Its owner can add it in a minute: <a href="/#make" data-gc="nav: make page (not here yet)">make a page for your leaderboard</a>.</div>';
        seen('not here yet');
        document.title = 'Leaderboard ' + BOARD + ' · not here yet · Timeless';
        return;
      }
      $('p-year').textContent = state.view === 'years' ? 'all' : y;
      $('p-flags').textContent = (state.hai ? ' --include-hai' : '') + (state.view === 'race' ? ' --race' : '') + (state.day && state.view === 'board' ? ' --day ' + state.day : '');
      $('p-years').innerHTML = state.years.map(k => '<button class="tbtn' + (k === y && state.view !== 'years' ? ' on' : '') + '" role="tab" aria-selected="' + (k === y) + '" data-year="' + k + '">' + k + '</button>').join('');
      const V = [['board', 'board'], ['race', 'race'], ['years', 'all years']];
      $('p-views').innerHTML = V.map(([k, t]) => '<button class="tbtn' + (k === state.view ? ' on' : '') + '" role="tab" aria-selected="' + (k === state.view) + '" data-view="' + k + '">' + t + '</button>').join('');
      const e = state.boards[y], B = e ? boardOf(y) : null, sc = B ? S.score(B, { includeHai: state.hai }) : null;
      $('p-status').innerHTML = state.view === 'years' ? '<span>all years · from cache</span><span>times: ' + tz + '</span>' : statusHtml(B, sc);
      const mh = state.view === 'years' ? '' : manageHtml(B);
      if (mh !== lastManage) { $('p-manage').innerHTML = mh; lastManage = mh; }
      const banner = state.view === 'years' ? '' : bannerHtml();
      if (banner !== lastBanner) { $('p-banner').innerHTML = banner; lastBanner = banner; }
      const st = state.view === 'years' ? null : staleInfo(e);
      if (st) seen(st.kind + (st.nodata ? ' (no data)' : '') + ' banner', 'year ' + y);
      let main;
      if (state.view === 'years') main = renderYears();
      else if (!e) main = '<div class="empty">loading ' + y + '…</div>';
      else if (!B || !B.members.length) main = '<div class="empty">' + (e.offline ? 'Nothing to show.' : 'No members to show for ' + y + ' yet.') + '</div>';
      else main = state.view === 'race' ? renderRace(B, sc) : renderBoard(B, sc);
      if (main !== lastMain) { $('p-main').innerHTML = main; lastMain = main; }
      document.title = (state.view === 'years' ? 'All years' : 'AoC ' + y + (state.day ? ' · day ' + state.day : '')) + ' · leaderboard ' + BOARD + ' · Timeless';
      writeHash();
      tick(true);
    }

    // ───── clocks: ages, countdowns, refresh ─────
    let unlockFired = 0;
    function tick(quiet) {
      const now = serverNow();
      document.querySelectorAll('[data-age]').forEach(el => { el.textContent = fmtAge(now - +el.dataset.age); });
      document.querySelectorAll('[data-until]').forEach(el => {
        const left = +el.dataset.until - now;
        el.textContent = fmtD(Math.max(0, Math.floor(left)));
        if (!quiet && left <= 0 && unlockFired !== +el.dataset.until) { unlockFired = +el.dataset.until; render(); setTimeout(() => loadBoard(state.year), 20000); }
      });
    }
    setInterval(() => tick(false), 1000);
    setInterval(() => {
      if (document.hidden || state.missing) return;
      if (state.view === 'years') loadOverview(); else loadBoard(state.year);
    }, REFRESH_MS);
    document.addEventListener('visibilitychange', () => {
      const e = state.boards[state.year];
      if (!document.hidden && !state.missing && state.view !== 'years' && (!e || Date.now() - e.loadedAt > REFRESH_MS)) loadBoard(state.year);
    });

    // ───── navigation ─────
    function writeHash() {
      const h = '#' + (state.view === 'years' ? 'years' : state.year + (state.view === 'race' ? '/race' : '') + (state.day && state.view === 'board' ? '/day/' + state.day : '')) + (state.hai ? '/hai' : '');
      if (location.hash !== h) history.replaceState(null, '', h);
    }
    function readHash() {
      const raw = location.hash.replace(/^#/, '');
      const mt = raw.match(/(?:^|[/&])manage=([A-Za-z0-9_-]{8,128})/);
      if (mt) ls.set(K('manage'), mt[1]);
      const p = raw.replace(/(?:^|[/&])manage=[^/&]*/, '').split('/').filter(Boolean);
      state.hai = p.includes('hai');
      if (p[0] === 'years') { state.view = 'years'; return; }
      const y = parseInt(p[0], 10);
      if (y) state.year = y;
      state.view = p.includes('race') ? 'race' : 'board';
      const i = p.indexOf('day');
      state.day = i >= 0 ? parseInt(p[i + 1], 10) || null : null;
    }
    function setYear(y) {
      if (!state.years.includes(y)) return false;
      if (state.year !== y) { state.day = null; state.thanksYear = null; }
      state.year = y;
      if (state.view === 'years') state.view = 'board';
      render();
      loadBoard(y);
      return true;
    }
    function setView(v) {
      state.view = v;
      if (v === 'years') loadOverview(); else if (!state.boards[state.year]) loadBoard(state.year);
      render();
    }

    $('app').addEventListener('click', ev => {
      const cell = ev.target.closest('td.dc[data-day]');
      if (cell) {   // a cell of the board: the same as clicking its day number
        const d = +cell.dataset.day; state.day = state.day !== d ? d : null;
        track(state.day ? 'day ' + d : 'day closed', 'year ' + state.year + ' · board cell');
        render();
        return;
      }
      const b = ev.target.closest('button');
      if (!b) return;
      if (b.dataset.year) {
        track('year ' + b.dataset.year, b.dataset.goboard ? 'all-years table' : 'tab');
        if (b.dataset.goboard) state.view = 'board';
        setYear(+b.dataset.year);
      }
      else if (b.dataset.view) { track('view ' + b.dataset.view, 'tab'); setView(b.dataset.view); }
      else if (b.dataset.day !== undefined) {
        const d = +b.dataset.day; state.day = d && state.day !== d ? d : null;
        track(state.day ? 'day ' + d : 'day closed', 'year ' + state.year + (d ? ' · day button' : ' · close button'));
        render();
      }
      else if (b.dataset.me) {
        const id = +b.dataset.me; state.me = state.me === id ? null : id; ls.set(K('me'), state.me); noteVisit();
        track(state.me ? 'me: marked' : 'me: unmarked', 'name click');
        render();
      }
      else if (b.id === 'p-hai') { state.hai = !state.hai; track(state.hai ? 'hai shown' : 'hai hidden', 'button'); render(); }
      else if (b.id === 'p-mtoggle') { state.manageOpen = !state.manageOpen; track(state.manageOpen ? 'manage: panel opened' : 'manage: panel closed'); render(); }
      else if (b.id === 'm-forget') { track('manage: forget on this device'); ls.set(K('manage'), null); state.manage = null; state.manageOpen = false; render(); }
    });

    document.addEventListener('keydown', ev => {
      if (ev.target.closest && ev.target.closest('input, textarea, select')) return;
      if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
      const i = state.years.indexOf(state.year);
      if (ev.key === 'ArrowLeft' && i > 0) { track('year ' + state.years[i - 1], 'key ←'); setYear(state.years[i - 1]); ev.preventDefault(); }
      else if (ev.key === 'ArrowRight' && i >= 0 && i < state.years.length - 1) { track('year ' + state.years[i + 1], 'key →'); setYear(state.years[i + 1]); ev.preventDefault(); }
      else if (ev.key === 'Escape' && state.day) { track('day closed', 'year ' + state.year + ' · key Esc'); state.day = null; render(); }
      else if (ev.key === ':' || ev.key === '/') { track('command line opened', 'key ' + ev.key); $('p-in').focus(); ev.preventDefault(); }
    });

    document.addEventListener('submit', async ev => {
      const id = ev.target.id;
      if (id === 'p-donate') {           // a member pastes a cookie while access is dead
        ev.preventDefault();
        const inp = $('p-donate-in'), msg = $('p-donate-msg'), btn = $('p-donate-btn');
        const v = inp.value.trim();
        if (!/^(session=)?[0-9a-fA-F]{64,512}$/.test(v)) { track('donate: not a cookie'); msg.textContent = 'That does not look like a session cookie: it is a long hex string, usually 128 characters.'; return; }
        btn.disabled = true; msg.textContent = 'checking with Advent of Code…';
        try {
          const r = await postJSON(API + '/donate', { cookie: v });
          track(r.ok ? 'donate: board is back' : 'donate: refused ' + r.status, 'year ' + state.year);
          if (r.ok) { inp.value = ''; state.thanksYear = state.year; state.boards = {}; lastBanner = null; await loadBoard(state.year); return; }
          msg.textContent = (r.body && r.body.error) || 'Something went wrong (HTTP ' + r.status + ').';
          if (r.status === 409) loadBoard(state.year);
        } catch (e) {
          track('donate: server down');
          msg.textContent = 'Our server is not responding. Try again in a few minutes.';
        } finally {
          if (document.body.contains(btn)) btn.disabled = false;
        }
      } else if (id === 'm-hai') {       // owner marks HAI for the shown year
        ev.preventDefault();
        const ids = [...ev.target.querySelectorAll('input[type=checkbox]:checked')].map(x => +x.value);
        const r = await postJSON(API + '/hai', { year: state.year, ids }, state.manage, 'PUT').catch(() => null);
        track(r && r.ok ? 'manage: HAI saved' : 'manage: HAI not saved ' + (r ? r.status : 'offline'), 'year ' + state.year + ' · ' + ids.length + ' HAI');
        if (r && r.ok) {
          const e = state.boards[state.year];
          if (e && e.data) e.data.hai = r.body.hai;
          lastManage = null; render();
          $('m-msg').textContent = '✓ saved: ' + r.body.hai.length + ' HAI in ' + state.year;
        } else $('m-msg').textContent = (r && r.body && r.body.error) || 'Could not save.';
      } else if (id === 'm-key') {       // owner replaces the key
        ev.preventDefault();
        const link = $('m-link').value.trim();
        const r = await postJSON(API + '/key', { link }, state.manage).catch(() => null);
        track(r && r.ok ? 'manage: key replaced' : 'manage: key not replaced ' + (r ? r.status : 'offline'));
        if (r && r.ok) { $('m-link').value = ''; $('m-msg').textContent = '✓ key replaced, ' + r.body.members + ' members'; state.boards = {}; loadBoard(state.year); }
        else $('m-msg').textContent = (r && r.body && r.body.error) || 'Could not replace the key.';
      }
    });

    // ───── command line ─────
    const HELP = 'commands:\n  2023 | year 2023       open a year\n  day 5 | d5             day breakdown (day 0 closes it)\n  board | race | years   switch view\n  hai                    show / hide HAI members\n  me <name>              mark yourself (me off: unmark)\n  clear                  clear output\nkeys: ← → year · Esc close day · : or / command line';
    $('p-cmd').addEventListener('submit', ev => {
      ev.preventDefault();
      const raw = $('p-in').value.trim(); $('p-in').value = '';
      const out = $('p-out'); if (!raw) return;
      const [c0, ...rest] = raw.split(/\s+/); const c = c0.toLowerCase(), arg = rest.join(' ');
      let msg = '', err = false;
      const yr = +(/^\d{4}$/.test(c) ? c : (c === 'year' ? arg : NaN));
      const dm = /^d(\d+)$/.exec(c);
      const B = boardOf(state.year);
      if (c === 'help' || c === '?') msg = HELP;
      else if (c === 'clear') msg = '';
      else if (yr) { if (setYear(yr)) msg = 'year ' + yr; else { msg = 'no such year: ' + yr + ' (' + state.years[state.years.length - 1] + '–' + state.years[0] + ')'; err = true; } }
      else if (c === 'day' || dm) {
        const d = +(dm ? dm[1] : arg);
        if (d === 0) { state.day = null; msg = 'day closed'; }
        else if (B && d >= 1 && d <= B.open) { state.day = d; state.view = 'board'; msg = 'day ' + d; }
        else { msg = 'day ' + (arg || d) + ' is not open yet or does not exist'; err = true; }
      }
      else if (['board', 'race', 'years'].includes(c)) { setView(c); msg = 'view: ' + c; }
      else if (c === 'hai') { state.hai = !state.hai; msg = state.hai ? 'HAI shown, N went up' : 'HAI hidden'; }
      else if (c === 'me') {
        if (arg === 'off') { state.me = null; ls.set(K('me'), null); noteVisit(); msg = 'unmarked'; }
        else {
          const f = B && arg && B.members.find(mm => nm(mm).toLowerCase().includes(arg.toLowerCase()));
          if (f) { state.me = f.id; ls.set(K('me'), f.id); noteVisit(); msg = 'you are: ' + nm(f); } else { msg = 'no such member: ' + arg; err = true; }
        }
      }
      else { msg = 'command not found: ' + c + ' (try help)'; err = true; }
      // only the command's name: arguments can be member names
      const name = c === '?' ? 'help' : yr || c === 'year' ? 'year' : dm ? 'day' : c === 'me' && arg === 'off' ? 'me off'
        : ['help', 'clear', 'day', 'board', 'race', 'years', 'hai', 'me'].includes(c) ? c : 'unknown';
      track('cmd: ' + name + (err ? ' (failed)' : ''));
      out.innerHTML = msg ? '<span class="' + (err ? 'err' : '') + '">' + esc('> ' + raw + '\n' + msg) + '</span>' : '';
      render();
    });

    window.addEventListener('hashchange', () => {
      readHash();
      if (!state.years.includes(state.year)) state.year = state.years[0];
      render();
      if (state.view === 'years') loadOverview(); else loadBoard(state.year);
    });

    // ───── start ─────
    (async () => {
      const openedWithManageLink = /manage=/.test(location.hash);
      readHash();
      if (!state.years.includes(state.year)) state.year = state.years[0];
      render();
      const token = ls.get(K('manage'));
      const [, mr] = await Promise.all([loadYears(), token ? getJSON(API + '/manage', { headers: { Authorization: 'Bearer ' + token } }).catch(() => null) : null]);
      if (token && mr && mr.ok) { state.manage = token; state.manageOpen = openedWithManageLink; if (openedWithManageLink) track('manage: link opened'); }
      else if (token && mr && mr.status === 401) { ls.set(K('manage'), null); track('manage: link no longer works', openedWithManageLink ? 'opened' : 'saved on device'); }
      if (!state.years.includes(state.year)) state.year = state.years[0];
      if (state.missing) return render();
      if (state.view === 'years') { loadOverview(); render(); }
      else loadBoard(state.year);
    })();
  }
})();
