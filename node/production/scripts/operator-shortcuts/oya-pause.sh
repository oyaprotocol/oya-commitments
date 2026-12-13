#!/bin/bash
# oya-pause / oya-resume: stop or start the local worker safely.
# Usage: oya-pause.sh            (stop the worker; Kubo and data are kept)
#        oya-pause.sh resume     (start it again and wait until healthy)
# The independently hosted inbox keeps queuing jobs while the worker is paused.
# Keychain-managed workers: use keychain-worker.py stop/start instead.
# Settings: OYA_ENV points to the saved compose.env
#   (default: $HOME/oya-private/local-inbox-node/compose.env).
set -euo pipefail
OYA_ENV="${OYA_ENV:-$HOME/oya-private/local-inbox-node/compose.env}"
[ -r "$OYA_ENV" ] || { echo "Cannot read $OYA_ENV. Set OYA_ENV to your saved compose.env." >&2; exit 2; }
# shellcheck source=/dev/null
. "$OYA_ENV"
URL="http://127.0.0.1:${OYA_HTTP_PORT:-8787}/healthz"
case "${1:-pause}" in
pause)
  docker compose stop node >/dev/null
  if curl -s --max-time 3 "$URL" >/dev/null; then
    echo "⚠️ Node is still answering. Wait a few seconds and try again."; exit 1
  fi
  echo "⏸️ Node paused. Jobs wait in the inbox until their deadline. Resume with: $0 resume"
  ;;
resume)
  docker compose start node >/dev/null
  for _ in $(seq 1 24); do
    curl -fs --max-time 3 "$URL" >/dev/null && { echo "▶️ Node resumed and healthy."; exit 0; }
    sleep 5
  done
  echo "⚠️ Node started but is not healthy yet. Check: docker compose logs --tail 50 node"; exit 1
  ;;
*) echo "Usage: $0 [pause|resume]" >&2; exit 2 ;;
esac
