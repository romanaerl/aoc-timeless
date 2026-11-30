#!/bin/bash
# Update aoc-api on the server by hand (a release through GitHub Actions does the same):
#   AOC_HOST=user@host bash server/update_service.sh
# Add a leaderboard or refresh its key (asks for the read-only link; it is not shown or saved on the Mac):
#   AOC_HOST=user@host bash server/update_service.sh add
set -euo pipefail
cd "$(dirname "$0")"
HOST="${AOC_HOST:?set AOC_HOST=user@host of the server, e.g. AOC_HOST=deploy@your-server bash server/update_service.sh}"
ssh "$HOST" 'rm -rf /tmp/aoc-server && mkdir -p /tmp/aoc-server'
scp -q aoc_api.py defaults.json install.sh aoc-api.service nginx-aoc.conf "$HOST":/tmp/aoc-server/
if [ "${1:-}" = add ]; then
  read -rsp "paste the read-only link and press Enter: " V; echo
  printf '%s' "$V" | ssh "$HOST" "cd /tmp/aoc-server && bash install.sh add"
else
  ssh -t "$HOST" "cd /tmp/aoc-server && bash install.sh ${1:-install}"
fi
ssh "$HOST" 'rm -rf /tmp/aoc-server'
