#!/bin/sh
# Imports the ECS notification workflow and its SMTP credential on every start,
# publishes the workflow, then starts n8n normally.
# SMTP settings come from .env (SMTP_*); the default is the local Mailpit.
# Edits made in the n8n UI to this workflow are overwritten on restart: duplicate
# it under a new name before customising it.

write_credentials() {
  cat > /tmp/ecs-credentials.json <<JSON
[{
  "id": "ecsMailpitSmtp01",
  "name": "ECS SMTP",
  "type": "smtp",
  "data": {
    "host": "${SMTP_HOST:-mailpit}",
    "port": ${SMTP_PORT:-1025},
    "secure": ${SMTP_SECURE:-false},
    "disableStartTls": ${SMTP_DISABLE_STARTTLS:-true},
    "user": "${SMTP_USER:-}",
    "password": "${SMTP_PASSWORD:-}"
  }
}]
JSON
}

import_credentials() {
  n8n import:credentials --input=/tmp/ecs-credentials.json >/tmp/ecs-import.log 2>&1
}

write_credentials

if [ ! -f /home/node/.n8n/.ecs-keys-ready ]; then
  # n8n 3.x creates its encryption keys the first time the server runs, and the
  # credential import needs them. On the very first boot, run n8n until the
  # import succeeds, then stop it and continue as normal.
  echo "[ecs] first start: letting n8n initialise its encryption keys"
  n8n start &
  pid=$!
  # Wait for the server (and its database migrations) before touching the DB.
  i=0
  until wget -q -O /dev/null http://127.0.0.1:5678/healthz 2>/dev/null; do
    i=$((i + 1)); [ $i -ge 120 ] && break; sleep 2
  done
  i=0
  until import_credentials; do
    i=$((i + 1))
    if [ $i -ge 60 ]; then echo "[ecs] credential import still failing:"; cat /tmp/ecs-import.log; break; fi
    sleep 3
  done
  kill $pid 2>/dev/null
  wait $pid 2>/dev/null
  touch /home/node/.n8n/.ecs-keys-ready
fi

if import_credentials; then echo "[ecs] SMTP credential imported (${SMTP_HOST:-mailpit}:${SMTP_PORT:-1025})"; else echo "[ecs] credential import failed:"; cat /tmp/ecs-import.log; fi
rm -f /tmp/ecs-credentials.json

n8n import:workflow --input=/opt/ecs/workflows/ecs-notifications.json || echo "[ecs] workflow import failed"
n8n publish:workflow --id=ecsNotifyWf00001 || echo "[ecs] workflow publish failed"

exec tini -- /docker-entrypoint.sh start
