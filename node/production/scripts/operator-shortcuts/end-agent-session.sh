#!/bin/bash
# end-agent-session: cleanup for operators who let an AI desktop agent work in a
# dedicated macOS node account. Run it in that account when the session is done.
# Usage: end-agent-session.sh
# It quits the Claude desktop app, deletes this account's local Claude app data,
# quits Safari, lists login items for review, and runs the node health check if set.
# It does not revoke the remote session: afterward, switch users (do not log out,
# so the node keeps running) and remove this account's session from the agent
# app's device list in your main account.
# Settings: OYA_CHECK optional path to a health-check command.
# Exit codes: 0 done, 1 cancelled or cleanup failed, 2 setup error,
#   otherwise the health check's own failing status.
set -uo pipefail
[ "$(uname)" = "Darwin" ] || { echo "macOS only." >&2; exit 2; }
if [ -n "${OYA_CHECK:-}" ] && [ ! -x "$OYA_CHECK" ]; then
  echo "❌ OYA_CHECK is set but not executable: $OYA_CHECK" >&2; exit 2
fi
ACCOUNT="$(id -un)"
APP_DATA="$HOME/Library/Application Support/Claude"
echo "Account: $ACCOUNT"
echo "This quits Claude in this account and DELETES this folder:"
echo "  $APP_DATA"
echo "The node keeps running."
printf 'Type this account name (%s) to continue: ' "$ACCOUNT"; read -r ANSWER
[ "$ANSWER" = "$ACCOUNT" ] || { echo "Cancelled. Nothing was deleted."; exit 1; }

osascript -e 'quit app "Claude"' >/dev/null 2>&1; sleep 3
pkill -x -u "$(id -u)" Claude 2>/dev/null; sleep 1
# pgrep: 0 = found, 1 = not found, anything else = the check itself failed.
# Only "not found" allows the delete below.
pgrep -x -u "$(id -u)" Claude >/dev/null 2>&1; RUNNING=$?
case "$RUNNING" in
  1) ;;
  0) echo "❌ Claude is still running in this account. Nothing was deleted. Quit it and run this again."; exit 1 ;;
  *) echo "❌ Could not verify that Claude stopped (pgrep status $RUNNING). Nothing was deleted."; exit 1 ;;
esac
rm -rf "$APP_DATA"
if [ -e "$APP_DATA" ]; then
  echo "❌ Could not remove $APP_DATA."; exit 1
fi
echo "✅ Claude closed; local app data removed."

osascript -e 'quit app "Safari"' >/dev/null 2>&1 && echo "✅ Safari closed."
echo "Login items (review; remove anything unexpected in System Settings > General > Login Items):"
if ITEMS="$(osascript -e 'tell application "System Events" to get the name of every login item' 2>/dev/null)"; then
  echo "  ${ITEMS:-none}"
else
  echo "  ⚠️ Could not inspect login items. Check System Settings > General > Login Items."
fi

CHECK_STATUS=0
if [ -n "${OYA_CHECK:-}" ]; then "$OYA_CHECK" || CHECK_STATUS=$?; fi
echo "Next (manual): switch users from the Apple menu (do not log out), then remove this account's session from the agent app's device list."
exit "$CHECK_STATUS"
