#!/bin/bash
# oya-send: sign, submit and follow one PUBLIC test message with the bundled client.
# Usage: oya-send.sh "message text"
# Settings:
#   OYA_ENV        saved compose.env (default: $HOME/oya-private/local-inbox-node/compose.env)
#   OYA_INBOX_URL  inbox URL, for example https://inbox.example.com
#   OYA_TARGET     inbox target name, for example my-node
#   OYA_AGENT_KEYCHAIN_SERVICE  optional macOS Keychain item holding the agent key;
#                  otherwise $OYA_LOCAL_DIR/agent-key is used.
# The message is published to IPFS and, in Ledger mode, logged on chain.
set -euo pipefail
umask 077
OYA_ENV="${OYA_ENV:-$HOME/oya-private/local-inbox-node/compose.env}"
[ -r "$OYA_ENV" ] || { echo "Cannot read $OYA_ENV. Set OYA_ENV to your saved compose.env." >&2; exit 2; }
# shellcheck source=/dev/null
. "$OYA_ENV"
: "${OYA_INBOX_URL:?Set OYA_INBOX_URL}" "${OYA_TARGET:?Set OYA_TARGET}"
MSG="${1:-}"
[ -n "$MSG" ] && [ "$#" -eq 1 ] || { echo "Usage: $0 \"message text\"" >&2; exit 2; }
[ "${#MSG}" -le 8000 ] || { echo "Message is longer than 8000 characters." >&2; exit 2; }

echo "This message will be PUBLIC:"; printf '  "%s"\n' "$MSG"
printf 'Send it? Type YES: '; read -r ANSWER
[ "$ANSWER" = "YES" ] || { echo "Cancelled."; exit 1; }

ID="$(date -u +%Y%m%dT%H%M%SZ)-$$"
WORK="$OYA_LOCAL_DIR/.send-$ID"; mkdir -m 700 "$WORK"
trap 'rm -f "$WORK/agent-key" "$WORK/message.txt"; rmdir "$WORK" 2>/dev/null || true' EXIT
mkdir -p -m 700 "$OYA_LOCAL_DIR/jobs"
printf '%s\n' "$MSG" > "$WORK/message.txt"
if [ -n "${OYA_AGENT_KEYCHAIN_SERVICE:-}" ]; then
  /usr/bin/security find-generic-password -s "$OYA_AGENT_KEYCHAIN_SERVICE" -w > "$WORK/agent-key"
else
  cp "$OYA_LOCAL_DIR/agent-key" "$WORK/agent-key"
fi
client() {
  docker run --rm --platform "$OYA_NODE_PLATFORM" --user "$OYA_CONTAINER_USER" \
    --mount "type=bind,src=$OYA_LOCAL_DIR,dst=/private" \
    --entrypoint node "$OYA_NODE_IMAGE" /app/src/inbox/client.mjs "$@"
}
JOB="/private/jobs/$ID.json"
client prepare "/private/.send-$ID/agent-key" "$OYA_TARGET" "/private/.send-$ID/message.txt" "$JOB" >/dev/null
rm -f "$WORK/agent-key"
client submit "$OYA_INBOX_URL" "$JOB" >/dev/null || echo "Submit did not confirm. Checking status anyway."
echo "Sent. Waiting for the node to publish it (up to about 3 minutes)..."
for _ in $(seq 1 36); do
  OUT="$(client status "$OYA_INBOX_URL" "$JOB" 2>/dev/null || true)"
  case "$OUT" in
    *'"logged"'*|*'"published"'*) echo "✅ Done:"; printf '%s\n' "$OUT"; echo "Job file: $OYA_LOCAL_DIR/jobs/$ID.json"; exit 0 ;;
    *'"failed"'*|*'"expired"'*|*'"rejected"'*) echo "❌ Not published:"; printf '%s\n' "$OUT"; exit 1 ;;
  esac
  sleep 5
done
echo "Still waiting. Check later with the job file: $OYA_LOCAL_DIR/jobs/$ID.json"
