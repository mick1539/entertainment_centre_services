#!/bin/sh
# Public demo address via a Cloudflare quick tunnel, for when phones can't reach
# the Mac directly (e.g. a managed firewall). The trycloudflare.com address is
# new every time the tunnel starts, so this script also points the app at it.
#
#   ./scripts/demo-tunnel.sh start    start the tunnel, update PUBLIC_BASE_URL, restart the app
#   ./scripts/demo-tunnel.sh status   show whether it is running and its address
#   ./scripts/demo-tunnel.sh stop     stop the tunnel
#
# Needs: Docker Desktop and cloudflared (brew install cloudflared).
# Anyone with the address can reach the demo while the tunnel runs: stop it after the demo.
set -e
cd "$(dirname "$0")/.."

DIR=.tunnel
PIDFILE=$DIR/cloudflared.pid
LOG=$DIR/cloudflared.log
URLFILE=$DIR/url
CLOUDFLARED=${CLOUDFLARED:-cloudflared}

[ -f .env ] || cp .env.example .env
PORT=$(grep -E '^HTTP_PORT=' .env | cut -d= -f2)
PORT=${PORT:-80}

running() { [ -f "$PIDFILE" ] && kill -0 "$(cat "$PIDFILE")" 2>/dev/null; }

set_base_url() {
  if grep -qE '^PUBLIC_BASE_URL=' .env; then
    sed -i.bak "s#^PUBLIC_BASE_URL=.*#PUBLIC_BASE_URL=$1#" .env && rm -f .env.bak
  else
    echo "PUBLIC_BASE_URL=$1" >> .env
  fi
}

admin_link() {
  docker compose exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc "SELECT link_token FROM person WHERE role = '"'"'admin'"'"' AND active ORDER BY created_at LIMIT 1"' 2>/dev/null | tr -d '[:space:]'
}

start() {
  if ! command -v "$CLOUDFLARED" >/dev/null 2>&1; then
    echo "cloudflared is not installed. Install it with: brew install cloudflared"; exit 1
  fi
  mkdir -p "$DIR"
  if running; then
    echo "Tunnel already running (pid $(cat "$PIDFILE")) at $(cat "$URLFILE" 2>/dev/null)"
    echo "To get a fresh address: $0 stop && $0 start"
    exit 0
  fi

  docker info >/dev/null 2>&1 || { echo "Docker isn't running. Start Docker Desktop, then run this again."; exit 1; }
  echo "Making sure the stack is running..."
  docker compose up -d >/dev/null 2>&1 || { echo "docker compose up failed; run 'docker compose up -d' to see why."; exit 1; }

  echo "Starting Cloudflare quick tunnel to http://localhost:$PORT ..."
  : > "$LOG"
  nohup "$CLOUDFLARED" tunnel --no-autoupdate --url "http://localhost:$PORT" >"$LOG" 2>&1 &
  echo $! > "$PIDFILE"

  URL=""
  i=0
  while [ $i -lt 60 ]; do
    URL=$(grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' "$LOG" | head -1 || true)
    [ -n "$URL" ] && break
    if ! running; then echo "cloudflared stopped unexpectedly. Log:"; tail -20 "$LOG"; exit 1; fi
    i=$((i + 1)); sleep 1
  done
  if [ -z "$URL" ]; then echo "No tunnel address after 60s. Log:"; tail -20 "$LOG"; stop; exit 1; fi
  echo "$URL" > "$URLFILE"

  set_base_url "$URL"
  echo "PUBLIC_BASE_URL=$URL written to .env; restarting the app..."
  docker compose up -d --force-recreate app >/dev/null 2>&1

  printf "Waiting for the public address to answer"
  i=0
  until curl -fs -o /dev/null --max-time 5 "$URL/healthz"; do
    i=$((i + 1))
    if [ $i -ge 30 ]; then echo; echo "Not answering yet; it can take a minute. Check with: $0 status"; break; fi
    printf "."; sleep 2
  done
  echo

  TOKEN=$(admin_link)
  echo
  echo "================================================================"
  echo " Demo address:   $URL"
  echo " Reprint the QR codes (old ones point at the previous address):"
  [ -n "$TOKEN" ] && echo "   $URL/login/$TOKEN?next=/qr" || echo "   $URL/qr  (sign in as admin first)"
  echo " Emails:         http://localhost:8025"
  echo " Stop after the demo: $0 stop"
  echo "================================================================"
  echo
  docker compose exec -T app node src/cli.js links 2>/dev/null || true
}

stop() {
  if running; then
    kill "$(cat "$PIDFILE")" 2>/dev/null || true
    echo "Tunnel stopped. Printed QR codes no longer work until you start a new tunnel and reprint."
  else
    echo "Tunnel is not running."
  fi
  rm -f "$PIDFILE" "$URLFILE"
}

status() {
  if running; then
    URL=$(cat "$URLFILE" 2>/dev/null)
    echo "Tunnel running (pid $(cat "$PIDFILE")) at $URL"
    if curl -fs -o /dev/null --max-time 5 "$URL/healthz"; then echo "Public address answers: OK"; else echo "Public address not answering (yet)"; fi
  else
    echo "Tunnel is not running. Start it with: $0 start"
  fi
  echo "App uses: $(grep -E '^PUBLIC_BASE_URL=' .env || echo 'PUBLIC_BASE_URL not set')"
}

case "${1:-}" in
  start) start ;;
  stop) stop ;;
  status) status ;;
  *) echo "Usage: $0 start|status|stop"; exit 1 ;;
esac
