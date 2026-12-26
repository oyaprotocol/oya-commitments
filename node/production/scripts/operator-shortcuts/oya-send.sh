#!/bin/bash
# oya-send: sign, submit and follow one PUBLIC test message with the bundled client.
# Usage: oya-send.sh "message text"
# Settings:
#   OYA_ENV        saved compose.env (default: $HOME/oya-private/local-inbox-node/compose.env)
#   OYA_INBOX_URL  inbox URL, for example https://inbox.example.com
#   OYA_TARGET     inbox target name, for example my-node
#   OYA_AGENT_KEYCHAIN_SERVICE  optional macOS Keychain item holding the agent key;
#                  otherwise $OYA_LOCAL_DIR/agent-key is used.
#   OYA_SEND_WAIT  seconds to wait for publication (default 180). A status check that
#                  stalls is stopped when this time runs out.
# Exit codes: 0 published, 1 not published, 2 usage, 3 unconfirmed (retry the saved file).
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
trap 'rm -f "$WORK/agent-key" "$WORK/message.txt" "$WORK/status.out"; rmdir "$WORK" 2>/dev/null || true' EXIT
mkdir -p -m 700 "$OYA_LOCAL_DIR/jobs"
printf '%s\n' "$MSG" > "$WORK/message.txt"
if [ -n "${OYA_AGENT_KEYCHAIN_SERVICE:-}" ]; then
  /usr/bin/security find-generic-password -s "$OYA_AGENT_KEYCHAIN_SERVICE" -w > "$WORK/agent-key"
else
  cp "$OYA_LOCAL_DIR/agent-key" "$WORK/agent-key"
fi
CLIENT=(docker run --rm --platform "$OYA_NODE_PLATFORM" --user "$OYA_CONTAINER_USER"
  --mount "type=bind,src=$OYA_LOCAL_DIR,dst=/private"
  --entrypoint node "$OYA_NODE_IMAGE" /app/src/inbox/client.mjs)
client() { "${CLIENT[@]}" "$@"; }
# bounded SECONDS COMMAND...: run a command, and stop it if it is still running after SECONDS.
bounded() {
  local secs="$1" pid dog nap rc=0; shift
  "$@" & pid=$!
  ( trap 'kill "$nap" 2>/dev/null' TERM
    sleep "$secs" & nap=$!
    wait "$nap" && kill "$pid" 2>/dev/null ) >/dev/null 2>&1 & dog=$!
  wait "$pid" 2>/dev/null || rc=$?
  kill "$dog" 2>/dev/null || true; wait "$dog" 2>/dev/null || true
  return "$rc"
}
JOB="/private/jobs/$ID.json"
client prepare "/private/.send-$ID/agent-key" "$OYA_TARGET" "/private/.send-$ID/message.txt" "$JOB" >/dev/null
rm -f "$WORK/agent-key"
SAVED="$OYA_LOCAL_DIR/jobs/$ID.json"
echo "Signed job saved: $SAVED"
RETRY="To retry, submit this same signed file with the client's submit command (run-locally.md, section 4). Do not run oya-send again: a new request could publish a second time."
if client submit "$OYA_INBOX_URL" "$JOB" >/dev/null 2>&1; then
  echo "Submitted. Waiting for the node to publish it (up to about $(( ${OYA_SEND_WAIT:-180} / 60 )) minutes)..."
else
  echo "⚠️ Submission unconfirmed. The inbox may or may not have it. Checking status..."
fi
DEADLINE=$(( SECONDS + ${OYA_SEND_WAIT:-180} ))
while :; do
  LEFT=$(( DEADLINE - SECONDS ))
  [ "$LEFT" -gt 0 ] || break
  # One status check may use at most the time that is left, and at most 30 seconds.
  bounded "$(( LEFT < 30 ? LEFT : 30 ))" "${CLIENT[@]}" status "$OYA_INBOX_URL" "$JOB" \
    > "$WORK/status.out" 2>/dev/null || true
  OUT="$(cat "$WORK/status.out")"
  case "$OUT" in
    *'"logged"'*|*'"published"'*) echo "✅ Published:"; printf '%s\n' "$OUT"; exit 0 ;;
    *'"failed"'*|*'"expired"'*|*'"rejected"'*) echo "❌ Not published:"; printf '%s\n' "$OUT"; exit 1 ;;
  esac
  LEFT=$(( DEADLINE - SECONDS ))
  [ "$LEFT" -gt 0 ] || break
  sleep "$(( LEFT < 5 ? LEFT : 5 ))"
done
echo "⚠️ Publication not confirmed. Job file: $SAVED"
echo "$RETRY"
exit 3
