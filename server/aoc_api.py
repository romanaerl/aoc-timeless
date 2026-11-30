#!/usr/bin/env python3
"""aoc_api: Advent of Code private leaderboards for aoc.doinga.com.

Python standard library only. Runs behind nginx on 127.0.0.1:8720 (systemd unit aoc-api).

What it does
  * Any leaderboard owner pastes their read-only link (…/private/view/<id>?view_key=…) on the home
    page. The service checks it with one request to AoC and, if AoC answers with that leaderboard,
    serves it at /<id>/. Pasting a fresh link for an existing board replaces its key.
  * Reads leaderboard JSON from adventofcode.com for a board and year at most once per 15 minutes,
    and only when someone opens that year. Requests to AoC go one at a time, at least 1 s apart.
  * Access per board, tried in order: the read-only key (main path), a session cookie set by the
    admin, a cookie a member pasted while access was dead. A member cookie is deleted as soon as the
    key or the admin cookie works again, or when AoC stops accepting it.
  * Keeps the last good AoC answer per board and year. A failed fetch never overwrites it.
  * Never logs or returns keys, cookies or tokens. Never combines boards into one ranking.

Endpoints (JSON)
  GET  /api/years                      years 2015 … current
  POST /api/boards                     {"link": …} create a board or refresh its key
  GET  /api/b/<id>                     does the board exist
  GET  /api/b/<id>/<year>              members and stars, fetch time, problem
  GET  /api/b/<id>/overview            every cached year of the board, never fetches
  POST /api/b/<id>/donate              {"cookie": …} from a member, only while access is dead
  POST /api/b/<id>/claim               {"claim": …} new manage link after the owner re-pasted a working read-only link
  GET  /api/b/<id>/manage              check a manage token (Authorization: Bearer …)
  POST /api/b/<id>/key                 {"link": …} replace the key (manage token)
  PUT  /api/b/<id>/hai                 {"year": 2026, "ids": [..]} members who solve with AI (manage token)
  GET  /api/status                     every board, without secrets (admin token)

Command line (run as the service user):
  aoc_api.py [--state DIR] [--cache DIR] serve [--port 8720]
  aoc_api.py add [LINK]                create or refresh a board (stdin if no argument), prints its manage token
  aoc_api.py set-cookie BOARD          fallback session cookie for a board (stdin)
  aoc_api.py manage-token BOARD        new manage token for a board
  aoc_api.py token                     new admin token
  aoc_api.py hai BOARD YEAR [ID ...]
  aoc_api.py user-agent "github.com/you/your-copy by you@example.com"
  aoc_api.py remove BOARD
  aoc_api.py status
"""
import argparse
import calendar
import collections
import hashlib
import hmac
import http.client
import http.server
import json
import os
import re
import secrets
import shutil
import sys
import threading
import time
import urllib.parse

MIN_INTERVAL = 15 * 60          # AoC asks for at most one request per 15 minutes
AOC_SPACING = 1.0               # seconds between any two requests to AoC
DONATE_PER_IP = 60              # one member-cookie try per minute per address
DONATE_PER_HOUR = 10            # and at most 10 checks per hour per board
CREATE_PER_IP = 30              # one new-link check per 30 s per address
CREATE_PER_HOUR = 30            # and at most 30 per hour in total
MAX_BOARDS = 2000
CLAIM_TTL = 10 * 60             # a re-pasted link can be exchanged for a new manage link within 10 minutes
MAX_BODY = 4096
DEFAULT_UA = 'github.com/romanaerl/aoc-timeless (Timeless leaderboard viewer)'   # AoC asks for the maintainer's contact; set your own with `user-agent`
HERE = os.path.dirname(os.path.abspath(__file__))
LINK_RE = re.compile(r'/private/view/(\d{1,12})(?:\.json)?/?\?(?:[^#\s]*&)?view_key=([A-Za-z0-9_-]{4,128})')


def now():
    return int(time.time())


def years_list(t=None):
    t = now() if t is None else t
    y = time.gmtime(t).tm_year
    start = calendar.timegm((y, 12, 1, 5, 0, 0))   # Dec 1 05:00 UTC: a new event starts
    last = y if t >= start else y - 1
    return list(range(last, 2014, -1))


def write_private(path, data):
    tmp = path + '.tmp'
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, 'w') as f:
        json.dump(data, f, ensure_ascii=False)
    os.chmod(tmp, 0o600)
    os.replace(tmp, path)


def read_json(path, default=None):
    try:
        with open(path) as f:
            return json.load(f)
    except (FileNotFoundError, ValueError):
        return default


def sha(s):
    return hashlib.sha256(s.encode()).hexdigest()


def compact(raw):
    """Raw AoC JSON → what the page needs (same as fromAoc in web/score.js)."""
    members = []
    for m in (raw.get('members') or {}).values():
        days = {}
        for d, lv in (m.get('completion_day_level') or {}).items():
            s1, s2 = lv.get('1'), lv.get('2')
            if not s1:
                continue
            days[str(int(d))] = [int(s1['get_star_ts']), int(s2['get_star_ts']) if s2 else None]
        members.append({'id': int(m['id']), 'name': m.get('name'), 'stars': int(m.get('stars') or 0),
                        'aocScore': int(m.get('local_score') or 0), 'days': days})
    members.sort(key=lambda m: m['id'])
    return {'year': int(raw['event']), 'numDays': int(raw.get('num_days') or 25),
            'day1': int(raw['day1_ts']) if raw.get('day1_ts') else None, 'members': members}


def parse_link(s):
    """The read-only link → (board id, key), or None."""
    m = LINK_RE.search((s or '').strip())
    return (int(m.group(1)), m.group(2)) if m else None


def clean_cookie(s):
    s = (s or '').strip().strip('"').strip()
    if s.lower().startswith('session='):
        s = s[8:]
    return s if re.fullmatch(r'[0-9a-fA-F]{64,512}', s) else None


class Store:
    """Per-board records and secrets in the state directory (0700); last good answers in the cache directory."""

    def __init__(self, state_dir, cache_dir):
        self.state_dir, self.cache_dir = state_dir, cache_dir
        self.boards_dir = os.path.join(state_dir, 'boards')
        os.makedirs(state_dir, mode=0o700, exist_ok=True)
        os.makedirs(self.boards_dir, mode=0o700, exist_ok=True)
        os.makedirs(cache_dir, exist_ok=True)
        self.settings_path = os.path.join(state_dir, 'settings.json')
        self.defaults = read_json(os.path.join(HERE, 'defaults.json'), {}) or {}
        self._files = {}            # path → (mtime_ns, data)
        self.lock = threading.Lock()

    def _read(self, path):
        try:
            mt = os.stat(path).st_mtime_ns
        except FileNotFoundError:
            self._files.pop(path, None)
            return None, None
        c = self._files.get(path)
        if not c or c[0] != mt:
            c = (mt, read_json(path))
            self._files[path] = c
        return c

    # global settings: admin token hash, User-Agent
    def settings(self):
        return self._read(self.settings_path)[1] or {}

    def update_settings(self, **kw):
        with self.lock:
            s = dict(read_json(self.settings_path, {}) or {})
            for k, v in kw.items():
                if v is None:
                    s.pop(k, None)
                else:
                    s[k] = v
            write_private(self.settings_path, s)

    def user_agent(self):
        return self.settings().get('userAgent') or DEFAULT_UA

    # boards
    def board_path(self, bid):
        return os.path.join(self.boards_dir, '%d.json' % bid)

    def board(self, bid):
        return self._read(self.board_path(bid))[1]

    def board_mtime(self, bid):
        return self._read(self.board_path(bid))[0]

    def board_ids(self):
        out = []
        for f in os.listdir(self.boards_dir):
            m = re.fullmatch(r'(\d+)\.json', f)
            if m:
                out.append(int(m.group(1)))
        return sorted(out)

    def save_board(self, bid, **kw):
        with self.lock:
            b = dict(read_json(self.board_path(bid), {}) or {})
            b.setdefault('id', bid)
            b.setdefault('createdAt', now())
            for k, v in kw.items():
                if v is None:
                    b.pop(k, None)
                else:
                    b[k] = v
            write_private(self.board_path(bid), b)
        return b

    def remove_board(self, bid):
        for p in (self.board_path(bid), self.member_path(bid)):
            if os.path.exists(p):
                os.remove(p)
        shutil.rmtree(os.path.join(self.cache_dir, str(bid)), ignore_errors=True)

    def hai(self, bid, year):
        b = self.board(bid) or {}
        h = b.get('hai')
        if h is None:
            h = (self.defaults.get('hai') or {}).get(str(bid), {})
        return [int(x) for x in h.get(str(year), [])]

    def member_path(self, bid):
        return os.path.join(self.boards_dir, '%d.member.json' % bid)

    def member_cookie(self, bid):
        return read_json(self.member_path(bid))

    def set_member_cookie(self, bid, cookie):
        write_private(self.member_path(bid), {'cookie': cookie, 'since': now()})

    def drop_member_cookie(self, bid):
        try:
            os.remove(self.member_path(bid))
            return True
        except FileNotFoundError:
            return False

    # cache
    def cache_path(self, bid, year):
        return os.path.join(self.cache_dir, str(bid), 'board-%d.json' % year)

    def cached(self, bid, year):
        return read_json(self.cache_path(bid, year))

    def save_cache(self, bid, year, raw, t):
        c = compact(raw)
        c['fetchedAt'] = t
        p = self.cache_path(bid, year)
        os.makedirs(os.path.dirname(p), exist_ok=True)
        with open(p + '.tmp', 'w') as f:
            json.dump(c, f, ensure_ascii=False)
        os.replace(p + '.tmp', p)
        return c


class AoC:
    """One GET to a leaderboard JSON. Never follows redirects. Requests go one at a time, spaced."""

    def __init__(self, base='https://adventofcode.com', timeout=15, spacing=AOC_SPACING):
        u = urllib.parse.urlsplit(base)
        self.https, self.host, self.timeout, self.spacing = u.scheme == 'https', u.netloc, timeout, spacing
        self.lock = threading.Lock()
        self.last = 0.0

    def get(self, year, board, ua, key=None, cookie=None):
        """→ ('ok', raw) | ('access', None) | ('missing', None) | ('aoc', None)"""
        path = '/%d/leaderboard/private/view/%d.json' % (year, board)
        if key:
            path += '?view_key=' + urllib.parse.quote(key, safe='')
        headers = {'User-Agent': ua, 'Accept': 'application/json'}
        if cookie:
            headers['Cookie'] = 'session=' + cookie
        cls = http.client.HTTPSConnection if self.https else http.client.HTTPConnection
        with self.lock:
            wait = self.last + self.spacing - time.monotonic()
            if wait > 0:
                time.sleep(wait)
            try:
                conn = cls(self.host, timeout=self.timeout)
                conn.request('GET', path, headers=headers)
                r = conn.getresponse()
                body = r.read(2_000_000)
                ctype = r.getheader('Content-Type') or ''
                conn.close()
            except (OSError, http.client.HTTPException):
                return 'aoc', None
            finally:
                self.last = time.monotonic()
        if r.status == 200 and 'json' in ctype:
            try:
                raw = json.loads(body)
            except ValueError:
                return 'aoc', None
            if int(raw.get('owner_id') or 0) != board or 'members' not in raw:
                return 'access', None
            return 'ok', raw
        if r.status == 404:
            return 'missing', None
        if r.status == 429 or r.status >= 500:
            return 'aoc', None
        return 'access', None   # 400 "You don't have permission…", redirects to login, HTML pages


class Limiter:
    def __init__(self, per_key, per_hour):
        self.per_key, self.per_hour = per_key, per_hour
        self.last, self.times, self.lock = {}, collections.deque(), threading.Lock()

    def take(self, key):
        """None if allowed, otherwise the reason."""
        t = now()
        with self.lock:
            while self.times and t - self.times[0] > 3600:
                self.times.popleft()
            if t - self.last.get(key, -10 ** 9) < self.per_key:
                return 'key'
            if len(self.times) >= self.per_hour:
                return 'hour'
            self.last[key] = t
            self.times.append(t)
            if len(self.last) > 10000:
                self.last = {k: v for k, v in self.last.items() if t - v < self.per_key}
            return None


class Service:
    def __init__(self, store, aoc, log=print):
        self.store, self.aoc, self.log = store, aoc, log
        self.locks = collections.defaultdict(threading.Lock)     # (board, year) → lock
        self.attempt = {}                                        # (board, year) → last attempt
        self.problem = {}                                        # (board, year) → last problem
        self.access = {}                                         # board → {ok, via, since, checkedAt}
        self.seen_mtime = {}                                     # board → record mtime
        self.create_limit = Limiter(CREATE_PER_IP, CREATE_PER_HOUR)
        self.donate_ip = Limiter(DONATE_PER_IP, 10 ** 9)
        self.donate_board = collections.defaultdict(lambda: Limiter(0, DONATE_PER_HOUR))
        self.claims = {}                                         # board → (hash of one-time claim, expires)

    def creds(self, bid):
        b = self.store.board(bid) or {}
        out = []
        if b.get('viewKey'):
            out.append(('key', {'key': b['viewKey']}))
        if b.get('cookie'):
            out.append(('cookie', {'cookie': b['cookie']}))
        mc = self.store.member_cookie(bid)
        if mc and mc.get('cookie'):
            out.append(('member', {'cookie': mc['cookie']}))
        return out

    def _forget(self, bid):
        for k in [k for k in self.attempt if k[0] == bid]:
            self.attempt.pop(k, None)
            self.problem.pop(k, None)

    def _note_change(self, bid):
        # new key or cookie written (by the CLI, the home page or a manage call) → retry every year now
        mt = self.store.board_mtime(bid)
        if self.seen_mtime.get(bid) != mt:
            self.seen_mtime[bid] = mt
            self._forget(bid)

    def _set_access(self, bid, ok, via):
        a = self.access.setdefault(bid, {'ok': None, 'via': None, 'since': None, 'checkedAt': None})
        t = now()
        if a['ok'] != ok or a['via'] != via:
            a['since'] = t
        a.update(ok=ok, via=via, checkedAt=t)

    def fetch(self, bid, year):
        """Try every credential once. Saves the cache on success. Returns the problem or None."""
        ua = self.store.user_agent()
        creds = self.creds(bid)
        if not creds:
            self._set_access(bid, False, None)
            return 'access'
        result = 'access'
        for via, c in creds:
            result, raw = self.aoc.get(year, bid, ua, **c)
            self.log('fetch %d/%d via %s: %s' % (bid, year, via, result))
            if result == 'ok':
                self.store.save_cache(bid, year, raw, now())
                self._set_access(bid, True, via)
                if via != 'member' and self.store.drop_member_cookie(bid):
                    self.log('board %d: member cookie deleted, own access works again' % bid)
                return None
            if result in ('aoc', 'missing'):
                return result
            if via == 'member':
                self.store.drop_member_cookie(bid)
                self.log('board %d: member cookie deleted, AoC no longer accepts it' % bid)
        self._set_access(bid, False, None)
        return result

    def exists(self, bid):
        return self.store.board(bid) is not None

    def board(self, bid, year, fetch=True):
        if not self.exists(bid):
            return None
        self._note_change(bid)
        k = (bid, year)
        with self.locks[k]:
            cache = self.store.cached(bid, year)
            last = max(self.attempt.get(k, 0), (cache or {}).get('fetchedAt') or 0)
            if fetch and now() - last >= MIN_INTERVAL:
                self.attempt[k] = now()
                self.problem[k] = self.fetch(bid, year)
                cache = self.store.cached(bid, year)
                last = max(self.attempt[k], (cache or {}).get('fetchedAt') or 0)
            out = {'year': year, 'board': bid, 'numDays': 12 if year >= 2025 else 25, 'day1': None, 'members': []}
            if cache:
                out.update({x: cache[x] for x in ('numDays', 'day1', 'members')})
            out.update({
                'fetchedAt': (cache or {}).get('fetchedAt'),
                'nextFetchAt': last + MIN_INTERVAL,
                'serverTime': now(),
                'problem': self.problem.get(k),
                'donate': (self.access.get(bid) or {}).get('ok') is False,
                'hai': self.store.hai(bid, year),
            })
            return out

    def overview(self, bid):
        if not self.exists(bid):
            return None
        out = {}
        for y in years_list():
            c = self.store.cached(bid, y)
            if c:
                out[str(y)] = {'year': y, 'numDays': c['numDays'], 'day1': c['day1'], 'fetchedAt': c['fetchedAt'],
                               'members': c['members'], 'hai': self.store.hai(bid, y)}
        return {'board': bid, 'serverTime': now(), 'years': out}

    def status(self):
        out = []
        for bid in self.store.board_ids():
            b = self.store.board(bid) or {}
            mc = self.store.member_cookie(bid)
            out.append({'board': bid, 'createdAt': b.get('createdAt'), 'access': self.access.get(bid),
                        'hasKey': bool(b.get('viewKey')), 'hasCookie': bool(b.get('cookie')),
                        'memberCookieSince': mc.get('since') if mc else None,
                        'cached': {str(y): (self.store.cached(bid, y) or {}).get('fetchedAt') for y in years_list()
                                   if os.path.exists(self.store.cache_path(bid, y))}})
        return {'serverTime': now(), 'userAgent': self.store.user_agent(), 'boards': out}

    def check_key(self, bid, key):
        """One request with a new key for the latest event. → (result, raw)"""
        return self.aoc.get(years_list()[0], bid, self.store.user_agent(), key=key)

    def accept_key(self, bid, key, raw):
        new = not self.exists(bid)
        token = secrets.token_urlsafe(18) if new else None
        kw = {'viewKey': key, 'keySetAt': now()}
        if token:
            kw['manageHash'] = sha(token)
        self.store.save_board(bid, **kw)
        self.store.save_cache(bid, years_list()[0], raw, now())
        self._forget(bid)
        self._set_access(bid, True, 'key')
        if self.store.drop_member_cookie(bid):
            self.log('board %d: member cookie deleted, new key set' % bid)
        self.log('board %d: %s with a new key, %d members' % (bid, 'created' if new else 'key replaced', len(raw.get('members') or {})))
        return new, token

    def create(self, ip, link):
        """Home page: a read-only link → (http status, answer)."""
        p = parse_link(link)
        if not p:
            return 400, {'error': 'Paste the whole read-only link: it contains /private/view/<number>?view_key=…'}
        bid, key = p
        if not self.exists(bid) and len(self.store.board_ids()) >= MAX_BOARDS:
            return 503, {'error': 'The site is full right now, sorry.'}
        why = self.create_limit.take(ip)
        if why:
            return 429, {'error': 'One link every 30 seconds, please.' if why == 'key' else 'Too many new links this hour. Try again later.'}
        result, raw = self.check_key(bid, key)
        self.log('new link for board %d: %s' % (bid, result))
        if result == 'aoc':
            return 503, {'error': 'adventofcode.com is not responding right now. Try again in a few minutes.'}
        if result != 'ok':
            return 400, {'error': 'Advent of Code did not accept this link for leaderboard %d. Copy the read-only link again; only the leaderboard owner can create one.' % bid}
        new, token = self.accept_key(bid, key, raw)
        ans = {'board': bid, 'url': '/%d/' % bid, 'created': new, 'members': len(raw.get('members') or {})}
        if token:
            ans['manageToken'] = token
        else:
            # whoever holds a working read-only link may get a new manage link (it replaces the old one):
            # one-time, for 10 minutes, so the page can offer a button without asking AoC again
            claim = secrets.token_urlsafe(18)
            self.claims[bid] = (sha(claim), now() + CLAIM_TTL)
            ans['claim'] = claim
        return 200, ans

    def claim(self, bid, claim):
        """Exchange a one-time claim for a new manage token; the old manage link stops working."""
        c = self.claims.get(bid)
        if not c or not claim or c[1] < now() or not hmac.compare_digest(sha(claim), c[0]):
            return None
        del self.claims[bid]
        token = secrets.token_urlsafe(18)
        self.store.save_board(bid, manageHash=sha(token))
        self.seen_mtime[bid] = self.store.board_mtime(bid)
        self.log('board %d: new manage link issued, the old one no longer works' % bid)
        return token

    def donate(self, bid, ip, value):
        """A member pastes their cookie while the board's access is dead. → (http status, message)"""
        if not self.exists(bid):
            return 404, 'No such leaderboard here.'
        if (self.access.get(bid) or {}).get('ok') is not False:
            return 409, 'Access to this leaderboard works right now, nothing to fix. Thank you!'
        cookie = clean_cookie(value)
        if not cookie:
            return 400, 'That does not look like a session cookie: it is a long hex string, usually 128 characters.'
        if self.donate_ip.take(ip):
            return 429, 'One try per minute, please wait a little.'
        if self.donate_board[bid].take('*'):
            return 429, 'Too many tries this hour. Ask the leaderboard owner for a fresh read-only link instead.'
        year = years_list()[0]
        result, raw = self.aoc.get(year, bid, self.store.user_agent(), cookie=cookie)
        self.log('board %d: member cookie check: %s' % (bid, result))
        if result == 'aoc':
            return 503, 'adventofcode.com is not responding right now. Try again in a few minutes.'
        if result != 'ok':
            return 400, 'AoC did not accept this cookie for leaderboard %d.' % bid
        self.store.set_member_cookie(bid, cookie)
        self.store.save_cache(bid, year, raw, now())
        self._forget(bid)
        self._set_access(bid, True, 'member')
        return 200, 'ok'

    def can_manage(self, bid, token):
        if not token:
            return False
        th = sha(token)
        admin = self.store.settings().get('tokenHash')
        if admin and hmac.compare_digest(th, admin):
            return True
        mh = (self.store.board(bid) or {}).get('manageHash')
        return bool(mh) and hmac.compare_digest(th, mh)

    def set_hai(self, bid, year, ids):
        b = self.store.board(bid) or {}
        h = b.get('hai')
        if h is None:
            h = dict((self.store.defaults.get('hai') or {}).get(str(bid), {}))
        h = dict(h)
        if ids:
            h[str(year)] = sorted(set(int(i) for i in ids))
        else:
            h.pop(str(year), None)
        self.store.save_board(bid, hai=h)
        self.seen_mtime[bid] = self.store.board_mtime(bid)   # HAI change: no need to refetch
        return h.get(str(year), [])


STATIC_TYPES = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
                '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.ico': 'image/x-icon'}


def make_handler(svc, static_dir=None):
    class H(http.server.BaseHTTPRequestHandler):
        server_version = 'aoc-api'
        sys_version = ''

        def log_message(self, fmt, *args):
            pass   # nginx keeps the access log; the service logs fetch results only

        def send(self, code, obj):
            body = json.dumps(obj, ensure_ascii=False).encode()
            self.send_response(code)
            self.send_header('Content-Type', 'application/json; charset=utf-8')
            self.send_header('Cache-Control', 'no-store')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def static(self, p):
            """Local development only (serve --static web): in production nginx serves the files."""
            rel = 'index.html' if p in ('', '/') or re.fullmatch(r'/\d{1,12}/?', p) else p.lstrip('/')
            full = os.path.realpath(os.path.join(static_dir, rel))
            if not full.startswith(os.path.realpath(static_dir) + os.sep) or not os.path.isfile(full):
                return self.send(404, {'error': 'Not found.'})
            with open(full, 'rb') as f:
                body = f.read()
            self.send_response(200)
            self.send_header('Content-Type', STATIC_TYPES.get(os.path.splitext(full)[1], 'application/octet-stream'))
            self.send_header('Content-Length', str(len(body)))
            self.send_header('Cache-Control', 'no-store')
            self.end_headers()
            self.wfile.write(body)

        def ip(self):
            return self.headers.get('X-Real-IP') or self.client_address[0]

        def token(self):
            a = self.headers.get('Authorization') or ''
            return a[7:].strip() if a.startswith('Bearer ') else ''

        def body(self):
            n = int(self.headers.get('Content-Length') or 0)
            if n > MAX_BODY:
                return None
            try:
                d = json.loads(self.rfile.read(n) or b'{}')
            except ValueError:
                return None
            return d if isinstance(d, dict) else None

        def route(self):
            p = urllib.parse.urlsplit(self.path).path
            m = re.fullmatch(r'/api/b/(\d{1,12})(?:/([a-z0-9]+))?', p)
            return p, (int(m.group(1)) if m else None), (m.group(2) if m else None)

        def do_GET(self):
            p, bid, sub = self.route()
            if p == '/api/years':
                return self.send(200, {'years': years_list(), 'serverTime': now()})
            if p == '/api/status':
                ok = svc.store.settings().get('tokenHash') and hmac.compare_digest(sha(self.token() or '-'), svc.store.settings()['tokenHash'])
                return self.send(200, svc.status()) if ok else self.send(401, {'error': 'Admin token required.'})
            if bid is not None:
                if not svc.exists(bid):
                    return self.send(404, {'error': 'No such leaderboard here yet.', 'board': bid})
                if sub is None:
                    return self.send(200, {'board': bid, 'years': years_list(), 'serverTime': now()})
                if sub == 'overview':
                    return self.send(200, svc.overview(bid))
                if sub == 'manage':
                    return self.send(200, {'ok': True}) if svc.can_manage(bid, self.token()) else self.send(401, {'error': 'This manage link is not valid.'})
                if sub.isdigit():
                    y = int(sub)
                    if y not in years_list():
                        return self.send(404, {'error': 'No such year.'})
                    return self.send(200, svc.board(bid, y))
                return self.send(404, {'error': 'Not found.'})
            if static_dir and not p.startswith('/api/'):
                return self.static(p)
            return self.send(404, {'error': 'Not found.'})

        def do_POST(self):
            p, bid, sub = self.route()
            data = self.body()
            if data is None:
                return self.send(400, {'error': 'Bad request.'})
            if p == '/api/boards':
                code, ans = svc.create(self.ip(), str(data.get('link') or ''))
                return self.send(code, ans)
            if bid is not None and sub == 'claim':
                t = svc.claim(bid, str(data.get('claim') or ''))
                return self.send(200, {'manageToken': t}) if t else self.send(400, {'error': 'This offer has expired. Paste the read-only link on the home page again.'})
            if bid is not None and sub == 'donate':
                code, msg = svc.donate(bid, self.ip(), str(data.get('cookie') or ''))
                return self.send(code, {'ok': True} if code == 200 else {'error': msg})
            if bid is not None and sub == 'key':
                if not svc.exists(bid) or not svc.can_manage(bid, self.token()):
                    return self.send(401, {'error': 'This manage link is not valid.'})
                pl = parse_link(str(data.get('link') or ''))
                if not pl or pl[0] != bid:
                    return self.send(400, {'error': 'Paste the read-only link of leaderboard %d.' % bid})
                result, raw = svc.check_key(bid, pl[1])
                if result != 'ok':
                    return self.send(400, {'error': 'Advent of Code did not accept this link (%s).' % result})
                svc.accept_key(bid, pl[1], raw)
                return self.send(200, {'ok': True, 'members': len(raw.get('members') or {})})
            return self.send(404, {'error': 'Not found.'})

        def do_PUT(self):
            p, bid, sub = self.route()
            data = self.body()
            if data is None or bid is None or sub != 'hai':
                return self.send(400 if data is None else 404, {'error': 'Bad request.' if data is None else 'Not found.'})
            if not svc.exists(bid) or not svc.can_manage(bid, self.token()):
                return self.send(401, {'error': 'This manage link is not valid.'})
            try:
                year, ids = int(data.get('year')), [int(i) for i in (data.get('ids') or [])]
            except (TypeError, ValueError):
                return self.send(400, {'error': 'Bad request.'})
            if year not in years_list() or len(ids) > 500:
                return self.send(400, {'error': 'Bad request.'})
            return self.send(200, {'year': year, 'hai': svc.set_hai(bid, year, ids)})

    return H


def main(argv=None):
    global MIN_INTERVAL
    ap = argparse.ArgumentParser(description='Advent of Code leaderboards service')
    ap.add_argument('--state', default=os.environ.get('STATE_DIRECTORY', '/var/lib/aoc-api'))
    ap.add_argument('--cache', default=os.environ.get('CACHE_DIRECTORY', '/var/cache/aoc-api'))
    ap.add_argument('--aoc-base', default='https://adventofcode.com')
    sub = ap.add_subparsers(dest='cmd', required=True)
    sp = sub.add_parser('serve')
    sp.add_argument('--host', default='127.0.0.1')
    sp.add_argument('--port', type=int, default=8720)
    sp.add_argument('--static', help='local development: also serve this folder (nginx does it in production)')
    sp.add_argument('--min-interval', type=int, default=MIN_INTERVAL, help=argparse.SUPPRESS)  # development only
    a_ = sub.add_parser('add')
    a_.add_argument('link', nargs='?')
    c = sub.add_parser('set-cookie')
    c.add_argument('board', type=int)
    mt = sub.add_parser('manage-token')
    mt.add_argument('board', type=int)
    sub.add_parser('token')
    h = sub.add_parser('hai')
    h.add_argument('board', type=int)
    h.add_argument('year', type=int)
    h.add_argument('ids', nargs='*', type=int)
    u = sub.add_parser('user-agent')
    u.add_argument('ua')
    r = sub.add_parser('remove')
    r.add_argument('board', type=int)
    sub.add_parser('status')
    a = ap.parse_args(argv)

    store = Store(a.state, a.cache)
    svc = Service(store, AoC(a.aoc_base), log=lambda s: print(s, flush=True))

    if a.cmd == 'serve':
        if a.min_interval != MIN_INTERVAL:
            MIN_INTERVAL = max(1, a.min_interval)
            print('development: AoC fetch interval %ds' % MIN_INTERVAL, flush=True)
        srv = http.server.ThreadingHTTPServer((a.host, a.port), make_handler(svc, a.static))
        srv.daemon_threads = True
        print('aoc_api on %s:%d, state %s, cache %s, %d boards' % (a.host, a.port, a.state, a.cache, len(store.board_ids())), flush=True)
        srv.serve_forever()
    elif a.cmd == 'add':
        p = parse_link(a.link or sys.stdin.read())
        if not p:
            sys.exit('That is not a read-only link (…/private/view/<number>?view_key=…).')
        result, raw = svc.check_key(*p)
        if result != 'ok':
            sys.exit('AoC did not accept it (%s). Nothing saved.' % result)
        new, token = svc.accept_key(p[0], p[1], raw)
        print('✓ board %d %s, %d members, page /%d/' % (p[0], 'created' if new else 'key replaced', len(raw['members']), p[0]))
        if token:
            print('manage token (shown once): %s' % token)
    elif a.cmd == 'set-cookie':
        if not svc.exists(a.board):
            sys.exit('No such board here.')
        v = clean_cookie(sys.stdin.read())
        if not v:
            sys.exit('That does not look like a session cookie.')
        result, raw = svc.aoc.get(years_list()[0], a.board, store.user_agent(), cookie=v)
        if result != 'ok':
            sys.exit('AoC did not accept it (%s). Nothing saved.' % result)
        store.save_board(a.board, cookie=v)
        store.save_cache(a.board, years_list()[0], raw, now())
        print('✓ fallback cookie saved for board %d' % a.board)
    elif a.cmd == 'manage-token':
        if not svc.exists(a.board):
            sys.exit('No such board here.')
        t = secrets.token_urlsafe(18)
        store.save_board(a.board, manageHash=sha(t))
        print(t)
    elif a.cmd == 'token':
        t = secrets.token_urlsafe(24)
        store.update_settings(tokenHash=sha(t))
        print(t)
    elif a.cmd == 'hai':
        if not svc.exists(a.board):
            sys.exit('No such board here.')
        print('HAI %d/%d: %s' % (a.board, a.year, svc.set_hai(a.board, a.year, a.ids)))
    elif a.cmd == 'user-agent':
        store.update_settings(userAgent=a.ua.strip() or None)
        print('User-Agent: %s' % store.user_agent())
    elif a.cmd == 'remove':
        store.remove_board(a.board)
        print('board %d removed' % a.board)
    elif a.cmd == 'status':
        print('User-Agent: %s' % store.user_agent())
        for bid in store.board_ids():
            b = store.board(bid) or {}
            mc = store.member_cookie(bid)
            cached = [y for y in years_list() if os.path.exists(store.cache_path(bid, y))]
            print('board %d · key %s · cookie %s · member cookie %s · cached %s' % (
                bid, 'set' if b.get('viewKey') else '-', 'set' if b.get('cookie') else '-',
                time.strftime('since %Y-%m-%d %H:%M UTC', time.gmtime(mc['since'])) if mc else '-',
                ', '.join(map(str, cached)) or '-'))


if __name__ == '__main__':
    main()
