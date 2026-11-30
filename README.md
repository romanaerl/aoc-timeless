# Timeless · a leaderboard for Advent of Code

**https://aoc.doinga.com**

We love Advent of Code and its private leaderboards. Timeless adds one more score to any private leaderboard, this year's or a past one. Each day is ranked by how fast you solved part two after part one: **Δ = ★2 − ★1**. Δ starts the moment part one is accepted, so it does not matter what time of day you solved it. Your time zone and your schedule make no difference, and neither does the year. You can join someone else's leaderboard and play one of its old years against the people who solved it back then. Leaderboards are never compared with each other. The interface is a terminal-style page.

- `/` is the home page. It explains the idea and has the form: the owner of a leaderboard pastes its Read Only Link from AoC (`…/private/view/<number>?view_key=…`). The service checks it with AoC once and creates the page.
- `/<number>/` is that leaderboard's page. Anyone with the address can open it, for example `/123456/`.
- The owner gets a **manage link** once (`/<number>/#manage=…`). With it the owner can mark HAI (heavy AI users) per year and replace the key. If the key stops working, pasting a fresh Read Only Link on the home page brings the page back.
- **Lost the manage link?** Paste the Read Only Link on the home page again. The site answers «already here» and shows a «give me a new manage link» button. It works once, within 10 minutes, and the old manage link stops working. This is safe because only the owner of a leaderboard can create a working Read Only Link. The manage link is also remembered in any browser where it was opened. An admin can issue a new one on the server: `sudo -u aocapi python3 /opt/aoc-api/aoc_api.py manage-token <number>`.
- **Recently opened.** The home page lists the last five leaderboards opened in this browser, with the owner's name and the member marked as «me», so nobody has to remember numbers. The list lives in the browser's localStorage (not a cookie) and is never sent to the server or to GoatCounter. «forget» clears it.

## How it is built

| Folder | What is in it |
|---|---|
| `web/` | `index.html` (the home page and the leaderboard page in one file), `app.js` (the screens), `score.js` (the scoring rules, one pure function), `style.css`, `og.png` (the link preview image), `shots/` (the screenshots in the home page gallery, taken from the anonymized test leaderboard 200303 in the local setup). On the server it lives in `/srv/static-sites/aoc`. |
| `server/` | `aoc_api.py`, a service on the Python standard library, listening on `127.0.0.1:8720` behind nginx. Also `aoc-api.service` (systemd), `install.sh`, `nginx-aoc.conf`, and `defaults.json` (default HAI per leaderboard number). `defaults.json` is empty in the repository: the real marks are kept on the server. |
| `tests/` | `score.test.js` checks that totals and daily points for 2020–2025 match the old PHP page point for point. `test_api.py` tests the service against a fake AoC. `fixtures/` holds anonymized JSON of a real leaderboard for 2020–2025: names are replaced with «Elf NN», member and leaderboard numbers are made up (the leaderboard is 200303) with their order kept, and star times are real. `hai.json` lists that leaderboard's HAI per year. |
| `tools/` | `php_expected.php` (took the expected totals from the old PHP page once), `fake_aoc.py` (a fake AoC for development), `og-card.html` (the source of `og.png`; how to render it is in the file). |

The browser computes the points. The service only fetches data from AoC and keeps the last good answer.

### Rules

For each day, take everyone who has the second star and sort by Δ, the time from the first star to the second. With equal Δ, whoever got the second star earlier is placed higher. First place gets N points, second gets N − 1, and so on. N is the number of members on the leaderboard who are not HAI, including members with zero stars. The year total is the sum over days.

### Access to AoC (separately for each leaderboard)

1. **Read-only key**, the main way. One key works for every year, 2015–2026.
2. **Cookie set by the admin**, the fallback (`install.sh set-cookie <number>`).
3. **Member's cookie.** If AoC rejects our access, the banner shows a field for a session cookie. Limits: one attempt per minute per address, and at most 10 checks per hour per leaderboard. The cookie is deleted as soon as the key works again, or when AoC stops accepting the cookie.

Each leaderboard and year is fetched from AoC at most once per 15 minutes, and only when someone opens it. Requests to AoC go one at a time, at least one second apart. New links on the home page: one per 30 seconds per address, at most 30 per hour in total. A failed fetch never overwrites the cache. The page shows the last data and a banner with the reason.

### Automation guidelines

Timeless follows the [automation guidelines](https://www.reddit.com/r/adventofcode/wiki/faqs/automation) of the r/adventofcode community wiki:

- **Throttled.** Each leaderboard and year is requested at most once per 15 minutes (`MIN_INTERVAL` in `server/aoc_api.py`), and only when someone opens it. Requests go one at a time, at least one second apart (`AOC_SPACING`).
- **Cached.** Every answer is kept on disk and served from there; a failed request never replaces it. Timeless never downloads puzzle inputs or puzzle text.
- **User-Agent with a contact.** By default it is `github.com/romanaerl/aoc-timeless (Timeless leaderboard viewer)` (`DEFAULT_UA`). The running site adds the maintainer's contact on the server with `aoc_api.py user-agent`. If you run your own copy, put your own contact there, since you are the one sending the requests.

### Analytics

GoatCounter, site `aocdoinga` (https://aocdoinga.goatcounter.com), with no cookies. `count.v5.js` (with `integrity`) in `index.html` counts views of `/` and `/<number>/` by itself. `app.js` sends every action as an event through `track(path, how)`: year, view, day, HAI, «me», commands, creating a page, the manage link, the member's cookie, links, the banners shown.

Event names contain only fixed words, years, days, HTTP statuses and the leaderboard number. They never contain links, keys, tokens, cookies or names, and command arguments are not sent. GoatCounter never gets the URL hash, which is where `#manage=` lives. On `localhost` and `127.*` count.js sends nothing. To stop counting your own visits, open `https://aoc.doinga.com/#toggle-goatcounter`. The CSP in `nginx-aoc.conf` allows `gc.zgo.at` and `aocdoinga.goatcounter.com`.

The service never writes keys, cookies or tokens to the log and never returns them. Leaderboards are not listed anywhere and are not merged into a combined ranking, as AoC asks.

## Run it locally

```bash
python3 tools/fake_aoc.py --port 8799 --key devkey123 &
python3 server/aoc_api.py --state dev/state --cache dev/cache --aoc-base http://127.0.0.1:8799 serve --static web
# open http://127.0.0.1:8720 and paste https://adventofcode.com/2025/leaderboard/private/view/200303?view_key=devkey123
curl 'http://127.0.0.1:8799/__mode?reject=1'   # AoC "rejects" access; ?down=1: AoC is down; no parameters: normal
node --test tests/score.test.js && python3 -m unittest discover -s tests
```

## Server

The service runs on the server behind aoc.doinga.com.

| What | Where |
|---|---|
| Page | `/srv/static-sites/aoc` |
| Service | `/opt/aoc-api`, service `aoc-api`, user `aocapi` |
| Keys, cookies, tokens (0700) | `/var/lib/aoc-api` |
| Last good answers | `/var/cache/aoc-api/<number>/board-<year>.json` |
| nginx | `/etc/nginx/sites-available/aoc.doinga.com`, Let's Encrypt certificate (certbot, auto-renewal) |

- **Releases.** A push to `main` only runs the tests (`ci.yml`). A push to the `production` branch deploys the site (`deploy-production.yml`, «Deploy → Production»). The steps:
  1. tests;
  2. the page, uploaded with rsync using `DEPLOY_SSH_KEY`, which can only write into `/srv/static-sites/aoc`;
  3. `install.sh update` using `DEPLOY_SERVICE_KEY`; the service restarts only if its code changed;
  4. a check that the site and `/api/years` answer 200.

  The secrets are `DEPLOY_HOST`, `DEPLOY_USER`, `DEPLOY_SSH_KEY` and `DEPLOY_SERVICE_KEY`. If one is missing, the deploy fails instead of passing with nothing deployed.
- **Who pushes to `production`.** Only the maintainer, with release tooling kept outside this repository. A manual run of the workflow on `production` redeploys the commit that is already there.
- **By hand:** `AOC_HOST=user@host bash server/update_service.sh`. To add a leaderboard from a terminal: `AOC_HOST=user@host bash server/update_service.sh add`.
- **Admin:** `bash install.sh token` prints the admin token. It works as a manage link for any leaderboard (`/<number>/#manage=<token>`) and opens `GET /api/status`. To issue a new manage link for one leaderboard: `sudo -u aocapi python3 /opt/aoc-api/aoc_api.py manage-token <number>`.
- **User-Agent:** AoC asks automated clients to name whoever maintains them: `… aoc_api.py user-agent "github.com/romanaerl/aoc-timeless by <contact>"`. The contact stays in the server settings, not in git. `install.sh status` shows the current value.
- **Logs:** `sudo journalctl -u aoc-api -n 100`. Status: `bash install.sh status`.
