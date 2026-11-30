#!/bin/bash
# aoc-api on the server. Run as deploy (uses sudo), from the folder with these files:
#   bash install.sh              install or update the service
#   bash install.sh update       same, restarts only if the code or the unit changed (GitHub Actions)
#   bash install.sh nginx        first time only: site folder + nginx vhost; then certbot
#   bash install.sh add          read a read-only link from stdin, check it with AoC, create the board (prints its manage token)
#   bash install.sh set-cookie ID   read a session cookie for board ID from stdin (fallback), check it with AoC, save
#   bash install.sh token        print a new admin token (manages every board, reads /api/status)
#   bash install.sh status       every board, without secrets
set -euo pipefail
cd "$(dirname "$0")"
MODE="${1:-install}"
RUN="sudo -u aocapi /usr/bin/python3 /opt/aoc-api/aoc_api.py"

if [ "$MODE" = update ]; then
  if cmp -s aoc_api.py /opt/aoc-api/aoc_api.py && cmp -s defaults.json /opt/aoc-api/defaults.json \
     && cmp -s aoc-api.service /etc/systemd/system/aoc-api.service; then
    echo "aoc_api: unchanged, no restart"; exit 0
  fi
  MODE=install
fi

case "$MODE" in
  install)
    id aocapi >/dev/null 2>&1 || sudo useradd --system --no-create-home --shell /usr/sbin/nologin aocapi
    sudo install -d -o aocapi -g aocapi -m 700 /var/lib/aoc-api
    sudo install -d -o aocapi -g aocapi -m 750 /var/cache/aoc-api
    sudo install -d -m 755 /opt/aoc-api
    sudo install -m 644 aoc_api.py defaults.json /opt/aoc-api/
    sudo install -m 644 aoc-api.service /etc/systemd/system/aoc-api.service
    sudo systemctl daemon-reload
    sudo systemctl enable aoc-api >/dev/null 2>&1
    sudo systemctl restart aoc-api
    sleep 1
    curl -fsS -o /dev/null -w "aoc_api: /api/years → %{http_code} (expect 200)\n" http://127.0.0.1:8720/api/years || true
    ;;
  nginx)
    VHOST=/etc/nginx/sites-available/aoc.doinga.com
    if [ -e "$VHOST" ]; then
      echo "$VHOST already exists (certbot edits it), not overwriting. Compare by hand with nginx-aoc.conf."; exit 1
    fi
    sudo install -d -o "${SITE_OWNER:-deploy}" -g "${SITE_OWNER:-deploy}" -m 755 /srv/static-sites/aoc
    sudo install -m 644 nginx-aoc.conf "$VHOST"
    sudo ln -sf "$VHOST" /etc/nginx/sites-enabled/aoc.doinga.com
    sudo nginx -t && sudo systemctl reload nginx
    echo "now: sudo certbot --nginx -d aoc.doinga.com && sudo certbot renew --dry-run --cert-name aoc.doinga.com"
    ;;
  add|set-cookie)
    $RUN "$MODE" "${@:2}"   # the link or cookie comes on stdin and is never echoed
    ;;
  token)
    $RUN token
    ;;
  status)
    $RUN status
    systemctl --no-pager --lines=5 status aoc-api || true
    ;;
  *)
    echo "unknown mode: $MODE"; exit 2
    ;;
esac
