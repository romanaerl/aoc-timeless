"""python3 -m unittest discover -s tests
Service tests against a fake adventofcode.com on localhost. No real AoC requests."""
import calendar
import hashlib
import http.server
import json
import os
import shutil
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.parse
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, '..', 'server'))
import aoc_api  # noqa: E402

BOARD = 200303   # the fixtures' board: an anonymized copy of a real one
API = '/api/b/%d' % BOARD
KEY = 'goodkey1'
LINK = 'https://adventofcode.com/2025/leaderboard/private/view/%d?view_key=%s' % (BOARD, KEY)
OWNER = 'a' * 128
MEMBER = 'b' * 128
T = [0]

# HAI for the fixture board, as if shipped in server/defaults.json (the real file ships empty).
FIXTURE_HAI = json.load(open(os.path.join(HERE, 'fixtures', 'hai.json')))


class Store(aoc_api.Store):
    def __init__(self, *a, **kw):
        super().__init__(*a, **kw)
        self.defaults = {'hai': {str(BOARD): FIXTURE_HAI}}


aoc_api.Store = Store
aoc_api.now = lambda: T[0]


class FakeAoC:
    """Serves tests/fixtures/aoc-YEAR.json for board BOARD when the key or cookie is accepted."""

    def __init__(self):
        self.valid_keys, self.valid_cookies, self.down, self.hits = {KEY}, {OWNER, MEMBER}, False, []
        fake = self

        class H(http.server.BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def do_GET(self):
                u = urllib.parse.urlsplit(self.path)
                q = urllib.parse.parse_qs(u.query)
                cookie = (self.headers.get('Cookie') or '').replace('session=', '')
                fake.hits.append((u.path, q.get('view_key', [None])[0], cookie or None))
                if fake.down:
                    return self.reply(502, 'text/html', b'<h1>Bad gateway</h1>')
                parts = u.path.split('/')
                y, board = int(parts[1]), int(parts[-1].split('.')[0])
                ok = board == BOARD and (q.get('view_key', [None])[0] in fake.valid_keys or cookie in fake.valid_cookies)
                if not ok:
                    return self.reply(400, 'text/plain', b"You don't have permission to view that private leaderboard.")
                p = os.path.join(HERE, 'fixtures', 'aoc-%d.json' % y)
                if not os.path.exists(p):
                    return self.reply(404, 'text/html', b'not found')
                with open(p, 'rb') as f:
                    return self.reply(200, 'application/json', f.read())

            def reply(self, code, ctype, body):
                self.send_response(code)
                self.send_header('Content-Type', ctype)
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        self.srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), H)
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()
        self.base = 'http://127.0.0.1:%d' % self.srv.server_address[1]

    def stop(self):
        self.srv.shutdown()
        self.srv.server_close()


class Base(unittest.TestCase):
    def setUp(self):
        T[0] = calendar.timegm((2025, 12, 7, 14, 30, 0))
        self.tmp = tempfile.mkdtemp()
        self.fake = FakeAoC()
        self.logs = []
        self.store = aoc_api.Store(os.path.join(self.tmp, 'state'), os.path.join(self.tmp, 'cache'))
        self.svc = aoc_api.Service(self.store, aoc_api.AoC(self.fake.base, timeout=5, spacing=0), log=self.logs.append)

    def tearDown(self):
        self.fake.stop()
        shutil.rmtree(self.tmp)

    def make(self, ip='9.9.9.9'):
        code, ans = self.svc.create(ip, LINK)
        self.assertEqual(code, 200, ans)
        return ans

    def assertNoSecrets(self, *texts):
        for t in texts + ('\n'.join(self.logs),):
            for s in (KEY, OWNER, MEMBER):
                self.assertNotIn(s, t)


class CreateTests(Base):
    def test_create_from_link(self):
        ans = self.make()
        self.assertEqual((ans['board'], ans['url'], ans['created'], ans['members']), (BOARD, '/%d/' % BOARD, True, 20))
        self.assertTrue(ans['manageToken'])
        self.assertEqual(oct(os.stat(self.store.board_path(BOARD)).st_mode & 0o777), '0o600')
        self.assertTrue(self.svc.can_manage(BOARD, ans['manageToken']))
        self.assertFalse(self.svc.can_manage(BOARD, 'nope'))
        # the check already filled the cache for the latest year: opening it makes no request
        n = len(self.fake.hits)
        self.assertEqual(len(self.svc.board(BOARD, 2025)['members']), 20)
        self.assertEqual(len(self.fake.hits), n)
        self.assertNoSecrets(json.dumps(ans).replace(ans['manageToken'], ''))

    def test_link_formats(self):
        self.assertEqual(aoc_api.parse_link(LINK), (BOARD, KEY))
        self.assertEqual(aoc_api.parse_link('  https://adventofcode.com/2026/leaderboard/private/view/42.json?view_key=abc_DEF-1 '), (42, 'abc_DEF-1'))
        self.assertEqual(aoc_api.parse_link('/private/view/42?order=stars&view_key=abcd'), (42, 'abcd'))
        self.assertIsNone(aoc_api.parse_link('https://adventofcode.com/2025/leaderboard/private/view/42'))
        self.assertIsNone(aoc_api.parse_link('hello'))

    def test_bad_link_and_unknown_board(self):
        self.assertEqual(self.svc.create('1.1.1.1', 'not a link')[0], 400)
        code, ans = self.svc.create('1.1.1.2', LINK.replace(KEY, 'wrongkey'))
        self.assertEqual(code, 400)
        self.assertIn('did not accept', ans['error'])
        self.assertFalse(self.svc.exists(BOARD))
        code, _ = self.svc.create('1.1.1.3', 'https://adventofcode.com/2025/leaderboard/private/view/777?view_key=%s' % KEY)
        self.assertEqual(code, 400)
        self.assertEqual(self.store.board_ids(), [])

    def test_existing_board_gets_new_key_but_no_new_token(self):
        first = self.make()
        self.fake.valid_keys = {'newkey99'}
        T[0] += 60
        code, ans = self.svc.create('2.2.2.2', LINK.replace(KEY, 'newkey99'))
        self.assertEqual(code, 200)
        self.assertFalse(ans['created'])
        self.assertNotIn('manageToken', ans)
        self.assertTrue(self.svc.can_manage(BOARD, first['manageToken']), 'the first manage link keeps working')
        self.assertEqual(self.store.board(BOARD)['viewKey'], 'newkey99')

    def test_lost_manage_link_claim(self):
        first = self.make()
        T[0] += 60
        code, ans = self.svc.create('2.2.2.2', LINK)
        self.assertEqual(code, 200)
        self.assertNotIn('manageToken', ans)
        self.assertTrue(ans['claim'])
        self.assertIsNone(self.svc.claim(BOARD, 'wrong'))
        tok = self.svc.claim(BOARD, ans['claim'])
        self.assertTrue(self.svc.can_manage(BOARD, tok))
        self.assertFalse(self.svc.can_manage(BOARD, first['manageToken']), 'the old manage link stops working')
        self.assertIsNone(self.svc.claim(BOARD, ans['claim']), 'a claim works once')
        T[0] += 60
        ans2 = self.svc.create('3.3.3.3', LINK)[1]
        T[0] += 601
        self.assertIsNone(self.svc.claim(BOARD, ans2['claim']), 'a claim expires after 10 minutes')
        self.assertTrue(self.svc.can_manage(BOARD, tok))
        self.assertNoSecrets(json.dumps(ans).replace(ans['claim'], ''))

    def test_create_limits(self):
        self.assertEqual(self.svc.create('3.3.3.3', LINK.replace(KEY, 'wrongkey'))[0], 400)
        self.assertEqual(self.svc.create('3.3.3.3', LINK)[0], 429, 'one link per 30 s per address')
        codes = []
        for i in range(31):
            T[0] += 1
            codes.append(self.svc.create('10.0.0.%d' % i, LINK.replace(KEY, 'wrongkey'))[0])
        self.assertEqual(codes.count(429), 2, 'at most 30 checks per hour in total')

    def test_aoc_down_while_creating(self):
        self.fake.down = True
        self.assertEqual(self.svc.create('4.4.4.4', LINK)[0], 503)
        self.assertFalse(self.svc.exists(BOARD))


class BoardTests(Base):
    def setUp(self):
        super().setUp()
        self.token = self.make()['manageToken']
        self.fake.hits.clear()

    def test_unknown_board(self):
        self.assertIsNone(self.svc.board(12345, 2025))
        self.assertIsNone(self.svc.overview(12345))

    def test_15_minute_rule_per_year(self):
        b = self.svc.board(BOARD, 2024)
        self.assertIsNone(b['problem'])
        self.assertEqual(len(b['members']), 20)
        self.assertEqual(b['hai'], [201212])
        self.assertEqual(len(self.fake.hits), 1)
        T[0] += 899
        self.svc.board(BOARD, 2024)
        self.assertEqual(len(self.fake.hits), 1, 'no second request within 15 minutes')
        T[0] += 1
        self.svc.board(BOARD, 2024)
        self.assertEqual(len(self.fake.hits), 2)

    def test_overview_never_fetches(self):
        self.svc.board(BOARD, 2024)
        n = len(self.fake.hits)
        self.assertEqual(sorted(self.svc.overview(BOARD)['years']), ['2024', '2025'])
        self.assertEqual(len(self.fake.hits), n)

    def test_dead_key_keeps_cache_and_opens_donation(self):
        good = self.svc.board(BOARD, 2025)
        self.fake.valid_keys = set()
        T[0] += 3600
        b = self.svc.board(BOARD, 2025)
        self.assertEqual(b['problem'], 'access')
        self.assertTrue(b['donate'])
        self.assertEqual(b['fetchedAt'], good['fetchedAt'], 'a failed fetch must not touch the cache')
        self.assertEqual(len(b['members']), 20)
        svc2 = aoc_api.Service(aoc_api.Store(self.store.state_dir, self.store.cache_dir), self.svc.aoc, log=self.logs.append)
        self.assertEqual(len(svc2.board(BOARD, 2025, fetch=False)['members']), 20, 'cache survives a restart')

    def test_falls_back_to_admin_cookie(self):
        self.store.save_board(BOARD, cookie=OWNER)
        self.fake.valid_keys = set()
        T[0] += 900
        self.assertIsNone(self.svc.board(BOARD, 2025)['problem'])
        self.assertEqual(self.svc.access[BOARD]['via'], 'cookie')

    def test_aoc_down_is_not_an_access_problem(self):
        self.fake.down = True
        T[0] += 1000
        b = self.svc.board(BOARD, 2025)
        self.assertEqual(b['problem'], 'aoc')
        self.assertFalse(b['donate'])
        self.assertEqual(len(self.fake.hits), 1, 'AoC down: no requests with other credentials')
        T[0] += 60
        self.svc.board(BOARD, 2025)
        self.assertEqual(len(self.fake.hits), 1, 'retry only after 15 minutes')

    def test_fresh_link_on_home_page_fixes_a_dead_board(self):
        self.fake.valid_keys = set()
        T[0] += 1000
        self.assertEqual(self.svc.board(BOARD, 2025)['problem'], 'access')
        self.fake.valid_keys = {'newkey99'}
        T[0] += 60
        self.assertEqual(self.svc.create('5.5.5.5', LINK.replace(KEY, 'newkey99'))[0], 200)
        b = self.svc.board(BOARD, 2025)
        self.assertIsNone(b['problem'])
        self.assertFalse(b['donate'])

    def test_member_cookie_flow(self):
        self.assertEqual(self.svc.donate(BOARD, '1.1.1.1', MEMBER)[0], 409, 'closed while access works')
        self.fake.valid_keys = set()
        T[0] += 1000
        self.assertEqual(self.svc.board(BOARD, 2025)['problem'], 'access')
        self.assertEqual(self.svc.donate(BOARD, '1.1.1.1', 'not-a-cookie')[0], 400)
        self.assertEqual(self.svc.donate(BOARD, '1.1.1.2', 'c' * 128)[0], 400, 'AoC rejects an unknown cookie')
        self.assertEqual(self.svc.donate(BOARD, '1.1.1.2', MEMBER)[0], 429, 'one try per minute per address')
        self.assertEqual(self.svc.donate(BOARD, '1.1.1.3', 'session=' + MEMBER)[0], 200)
        self.assertEqual(oct(os.stat(self.store.member_path(BOARD)).st_mode & 0o777), '0o600')
        T[0] += 5
        b = self.svc.board(BOARD, 2025)
        self.assertIsNone(b['problem'])
        self.assertEqual(self.svc.access[BOARD]['via'], 'member')
        self.fake.valid_keys = {KEY}
        T[0] += 900
        self.svc.board(BOARD, 2025)
        self.assertEqual(self.svc.access[BOARD]['via'], 'key')
        self.assertFalse(os.path.exists(self.store.member_path(BOARD)), 'member cookie deleted once the key works')
        self.assertNoSecrets(json.dumps(b), json.dumps(self.svc.status()))

    def test_member_cookie_deleted_when_aoc_stops_accepting_it(self):
        self.fake.valid_keys = set()
        T[0] += 1000
        self.svc.board(BOARD, 2025)
        self.assertEqual(self.svc.donate(BOARD, '9.9.9.9', MEMBER)[0], 200)
        self.fake.valid_cookies = set()
        T[0] += 900
        self.assertEqual(self.svc.board(BOARD, 2025)['problem'], 'access')
        self.assertFalse(os.path.exists(self.store.member_path(BOARD)))

    def test_donation_limit_per_board(self):
        self.fake.valid_keys = set()
        T[0] += 1000
        self.svc.board(BOARD, 2025)
        n = len(self.fake.hits)
        codes = []
        for i in range(12):
            T[0] += 1
            codes.append(self.svc.donate(BOARD, '10.0.0.%d' % i, 'c' * 128)[0])
        self.assertEqual(codes, [400] * 10 + [429, 429])
        self.assertEqual(len(self.fake.hits) - n, 10)

    def test_hai_defaults_and_changes(self):
        self.assertEqual(self.store.hai(BOARD, 2025), [200606, 201212])
        self.assertEqual(self.svc.set_hai(BOARD, 2026, [5, 4, 5]), [4, 5])
        self.assertEqual(self.store.hai(BOARD, 2025), [200606, 201212], 'defaults are kept for other years')
        self.assertEqual(self.svc.set_hai(BOARD, 2025, []), [])
        n = len(self.fake.hits)
        self.svc.board(BOARD, 2025)
        self.assertEqual(len(self.fake.hits), n, 'changing HAI does not refetch')

    def test_years(self):
        self.assertEqual(aoc_api.years_list(calendar.timegm((2026, 11, 29, 12, 0, 0)))[0], 2025)
        self.assertEqual(aoc_api.years_list(calendar.timegm((2026, 12, 1, 4, 59, 59)))[0], 2025)
        self.assertEqual(aoc_api.years_list(calendar.timegm((2026, 12, 1, 5, 0, 0)))[0], 2026)
        self.assertEqual(aoc_api.years_list()[-1], 2015)


class HttpTests(Base):
    def setUp(self):
        super().setUp()
        self.store.update_settings(tokenHash=hashlib.sha256(b'admin').hexdigest())
        self.srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), aoc_api.make_handler(self.svc))
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()
        self.url = 'http://127.0.0.1:%d' % self.srv.server_address[1]

    def tearDown(self):
        self.srv.shutdown()
        self.srv.server_close()
        super().tearDown()

    def req(self, method, path, body=None, token=None):
        r = urllib.request.Request(self.url + path, method=method, data=json.dumps(body).encode() if body is not None else None)
        r.add_header('Content-Type', 'application/json')
        if token:
            r.add_header('Authorization', 'Bearer ' + token)
        try:
            with urllib.request.urlopen(r) as resp:
                return resp.status, json.loads(resp.read().decode())
        except urllib.error.HTTPError as e:
            with e:
                return e.code, json.loads(e.read().decode())

    def test_endpoints(self):
        self.assertEqual(self.req('GET', API)[0], 404)
        self.assertEqual(self.req('GET', API + '/2025')[0], 404)
        code, ans = self.req('POST', '/api/boards', {'link': LINK})
        self.assertEqual(code, 200)
        tok = ans['manageToken']
        self.assertEqual(self.req('GET', API)[0], 200)
        code, b = self.req('GET', API + '/2025')
        self.assertEqual((code, len(b['members'])), (200, 20))
        self.assertEqual(self.req('GET', API + '/2031')[0], 404)
        self.assertEqual(self.req('GET', '/api/years')[1]['years'][0], 2025)
        self.assertEqual(self.req('GET', API + '/manage')[0], 401)
        self.assertEqual(self.req('GET', API + '/manage', token=tok)[0], 200)
        self.assertEqual(self.req('GET', API + '/manage', token='admin')[0], 200, 'admin token manages any board')
        self.assertEqual(self.req('PUT', API + '/hai', {'year': 2025, 'ids': [1]})[0], 401)
        self.assertEqual(self.req('PUT', API + '/hai', {'year': 2025, 'ids': [1, 2]}, token=tok), (200, {'year': 2025, 'hai': [1, 2]}))
        self.assertEqual(self.req('POST', API + '/key', {'link': LINK}, token='x')[0], 401)
        self.assertEqual(self.req('POST', API + '/key', {'link': LINK.replace(str(BOARD), '42')}, token=tok)[0], 400)
        self.assertEqual(self.req('POST', API + '/key', {'link': LINK}, token=tok)[0], 200)
        self.assertEqual(self.req('POST', API + '/donate', {'cookie': MEMBER})[0], 409)
        self.assertEqual(self.req('POST', API + '/claim', {'claim': 'nope'})[0], 400)
        self.assertEqual(self.req('GET', '/api/status')[0], 401)
        code, st = self.req('GET', '/api/status', token='admin')
        self.assertEqual((code, st['boards'][0]['board']), (200, BOARD))
        self.assertNoSecrets(json.dumps(b), json.dumps(st), json.dumps(self.req('GET', API + '/overview')[1]))


if __name__ == '__main__':
    unittest.main()
