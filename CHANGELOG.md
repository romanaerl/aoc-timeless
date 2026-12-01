# Changelog

Timeless carries no version in its code: https://aoc.doinga.com runs whatever is on `production`. The releases are the tags `vX.Y.Z` on GitHub, and this file says what each one brought.

## 1.0.0 — 2026-12-01

The first release, the one running at https://aoc.doinga.com as Advent of Code 2026 begins.

- Any private Advent of Code leaderboard, this year's or a past one, ranked day by day by Δ = ★2 − ★1, the time from the first star to the second. The time of day you started and the year make no difference. The owner pastes the Read Only Link on the home page, and the page lives at `/<number>/`.
- The manage link: HAI (heavy AI users) per year, replacing the key, and a new manage link by pasting the Read Only Link again.
- The home page: the idea, a screenshot gallery (the board, a day, the race, all years) and the last five leaderboards opened in this browser, kept in localStorage and never sent anywhere.
- The board: any cell opens its day.
- Link previews: an og.png card and Open Graph tags for Telegram, Slack, Reddit and Mastodon.
- The service on the Python standard library: each leaderboard and year fetched at most once per 15 minutes and only when someone opens it, requests one at a time, every answer cached and never replaced by a failure, a User-Agent that names the repository and the maintainer's contact. The r/adventofcode automation guidelines are in the README.
- Tests: the scoring matches the old PHP page point for point for 2020–2025, and the service is tested against a fake AoC.
- GoatCounter analytics without cookies. The service never logs or returns keys, cookies or tokens.
