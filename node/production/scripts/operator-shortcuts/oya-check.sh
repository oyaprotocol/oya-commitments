#!/bin/bash
# oya-check: one-line, read-only health summary for a local inbox worker.
# Usage: oya-check.sh
# The worker's /healthz HTTP status decides the result: 200 exits 0, anything else exits 1.
# Settings: OYA_ENV points to the saved compose.env
#   (default: $HOME/oya-private/local-inbox-node/compose.env).
set -uo pipefail
OYA_ENV="${OYA_ENV:-$HOME/oya-private/local-inbox-node/compose.env}"
[ -r "$OYA_ENV" ] || { echo "Cannot read $OYA_ENV. Set OYA_ENV to your saved compose.env." >&2; exit 2; }
# shellcheck source=/dev/null
. "$OYA_ENV"
URL="http://127.0.0.1:${OYA_HTTP_PORT:-8787}/healthz"
BODY_FILE="$(mktemp)"; trap 'rm -f "$BODY_FILE"' EXIT
CODE="$(curl -sS --max-time 5 -o "$BODY_FILE" -w '%{http_code}' "$URL" 2>/dev/null)" || CODE=000
if [ "$CODE" = "000" ]; then
  echo "❌ Node is not answering at $URL. Check that Docker is running, then: docker compose ps"
  exit 1
fi
python3 - "$CODE" "$BODY_FILE" <<'PY'
import datetime, json, sys
code, path = int(sys.argv[1]), sys.argv[2]
healthy = code == 200
try:
    with open(path) as body:
        health = json.load(body)
except ValueError:
    health = None
if not isinstance(health, dict):
    print(f"{'✅' if healthy else '❌'} Node answered HTTP {code} with an unreadable health reply.")
    sys.exit(0 if healthy else 1)
status = health.get("status") if isinstance(health.get("status"), str) else "unknown"
done = health.get("completed") if isinstance(health.get("completed"), int) else 0
seen = "unknown"
poll = health.get("lastPollAt")
if isinstance(poll, str):
    try:
        then = datetime.datetime.fromisoformat(poll.replace("Z", "+00:00"))
        if then.tzinfo is not None:
            age = int((datetime.datetime.now(datetime.timezone.utc) - then).total_seconds())
            seen = f"{age} seconds ago"
    except ValueError:
        pass
summary = f"State: {status}. Last inbox check: {seen}. Jobs done since start: {done}."
if healthy:
    print(f"✅ Node is healthy. {summary}")
    sys.exit(0)
print(f"❌ Node answered but is not healthy (HTTP {code}). {summary}")
sys.exit(1)
PY
