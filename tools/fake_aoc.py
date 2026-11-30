#!/usr/bin/env python3
"""A fake adventofcode.com for local development. Serves tests/fixtures/aoc-YEAR.json.

  python3 tools/fake_aoc.py --port 8799 --key devkey123
  curl 'http://127.0.0.1:8799/__mode?reject=1'   # every key/cookie is refused (access dead)
  curl 'http://127.0.0.1:8799/__mode?down=1'     # AoC answers 502
  curl 'http://127.0.0.1:8799/__mode'            # back to normal

Cookies: any 128-hex string starting with 'b' is accepted as a member cookie.
"""
import argparse
import http.server
import json
import os
import urllib.parse

HERE = os.path.dirname(os.path.abspath(__file__))
FIX = os.path.join(HERE, '..', 'tests', 'fixtures')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--port', type=int, default=8799)
    ap.add_argument('--key', default='devkey123')
    a = ap.parse_args()
    mode = {'reject': False, 'down': False}

    class H(http.server.BaseHTTPRequestHandler):
        def log_message(self, fmt, *args):
            print('fake AoC:', self.path.split('?')[0], fmt % args, flush=True)

        def reply(self, code, ctype, body):
            self.send_response(code)
            self.send_header('Content-Type', ctype)
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            u = urllib.parse.urlsplit(self.path)
            q = urllib.parse.parse_qs(u.query)
            if u.path == '/__mode':
                mode['reject'], mode['down'] = 'reject' in q, 'down' in q
                return self.reply(200, 'application/json', json.dumps(mode).encode())
            if mode['down']:
                return self.reply(502, 'text/html', b'<h1>502</h1>')
            key = q.get('view_key', [''])[0]
            cookie = (self.headers.get('Cookie') or '').replace('session=', '')
            member = len(cookie) == 128 and cookie.startswith('b')
            if mode['reject'] and not member or (key != a.key and not member):
                return self.reply(400, 'text/plain', b"You don't have permission to view that private leaderboard.")
            y = u.path.split('/')[1]
            p = os.path.join(FIX, 'aoc-%s.json' % y)
            if not os.path.exists(p):
                return self.reply(404, 'text/html', b'not found')
            with open(p, 'rb') as f:
                return self.reply(200, 'application/json', f.read())

    print('fake AoC on 127.0.0.1:%d, key %s' % (a.port, a.key), flush=True)
    http.server.ThreadingHTTPServer(('127.0.0.1', a.port), H).serve_forever()


if __name__ == '__main__':
    main()
