#!/bin/sh
# Points QR codes and email links at this Mac's address on the wifi, so phones
# on the same network can open them. Run from the repo folder:
#   ./scripts/use-lan-ip.sh            (detects the IP)
#   ./scripts/use-lan-ip.sh 192.168.1.20   (or give it yourself)
# Re-run whenever the Mac gets a new IP (e.g. on a different wifi).
set -e
cd "$(dirname "$0")/.."

IP="$1"
if [ -z "$IP" ]; then
  for IFACE in en0 en1 en2 en3 en4 en5; do
    IP=$(ipconfig getifaddr "$IFACE" 2>/dev/null || true)
    [ -n "$IP" ] && break
  done
fi
if [ -z "$IP" ]; then
  # Linux fallback
  IP=$(hostname -I 2>/dev/null | awk '{print $1}')
fi
if [ -z "$IP" ]; then
  echo "Could not detect the LAN IP. Find it in System Settings > Wi-Fi > Details, then run: $0 <ip>"
  exit 1
fi

[ -f .env ] || cp .env.example .env
PORT=$(grep -E '^HTTP_PORT=' .env | cut -d= -f2)
URL="http://$IP"
[ -n "$PORT" ] && [ "$PORT" != "80" ] && URL="$URL:$PORT"

if grep -qE '^PUBLIC_BASE_URL=' .env; then
  sed -i.bak "s#^PUBLIC_BASE_URL=.*#PUBLIC_BASE_URL=$URL#" .env && rm -f .env.bak
else
  echo "PUBLIC_BASE_URL=$URL" >> .env
fi
echo "PUBLIC_BASE_URL=$URL written to .env"

if docker compose ps --status running -q app >/dev/null 2>&1 && [ -n "$(docker compose ps --status running -q app)" ]; then
  docker compose up -d --force-recreate app >/dev/null 2>&1
  echo "App restarted. Open $URL on your phone (same wifi), and reprint the QR codes from $URL/qr"
  sleep 3
  docker compose exec app node src/cli.js links
else
  echo "Start the stack with: docker compose up -d --build"
fi
