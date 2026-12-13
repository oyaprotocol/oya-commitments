#!/bin/bash
# oya-check: one-line, read-only health summary for a local inbox worker.
# Usage: oya-check.sh
# Settings: OYA_ENV points to the saved compose.env
#   (default: $HOME/oya-private/local-inbox-node/compose.env).
set -uo pipefail
OYA_ENV="${OYA_ENV:-$HOME/oya-private/local-inbox-node/compose.env}"
[ -r "$OYA_ENV" ] || { echo "Cannot read $OYA_ENV. Set OYA_ENV to your saved compose.env." >&2; exit 2; }
# shellcheck source=/dev/null
. "$OYA_ENV"
URL="http://127.0.0.1:${OYA_HTTP_PORT:-8787}/healthz"
BODY="$(curl -sS --max-time 5 "$URL" 2>/dev/null)" || BODY=""
if [ -z "$BODY" ]; then
  echo "❌ Node is not answering at $URL. Check that Docker is running, then: docker compose ps"
  exit 1
fi
printf '%s' "$BODY" | python3 -c '
import json, sys, datetime
try:
    h = json.load(sys.stdin)
except ValueError:
    print("⚠️ Node answered, but its health reply was not JSON."); sys.exit(1)
status = h.get("status", "unknown")
done = h.get("completed", 0)
poll = h.get("lastPollAt")
age = None
if poll:
    t = datetime.datetime.fromisoformat(poll.replace("Z", "+00:00"))
    age = int((datetime.datetime.now(datetime.timezone.utc) - t).total_seconds())
if status in ("stopped", "shutting_down"):
    print(f"❌ Node is {status}."); sys.exit(1)
if age is None or age > 120:
    seen = "never" if age is None else f"{age // 60} minutes ago"
    print(f"⚠️ Node answered, but its last inbox check was {seen}. State: {status}."); sys.exit(1)
print(f"✅ Node is running. Last inbox check: {age} seconds ago. State: {status}. Jobs done since start: {done}.")
'
