#!/bin/bash
# end-agent-session: cleanup for operators who let an AI desktop agent work in a
# dedicated macOS node account. Run it in that account when the session is done.
# Usage: end-agent-session.sh
# It quits the Claude desktop app, removes its local sign-in data, quits Safari,
# lists login items for review, and runs the node health check if present.
# Afterward: switch users (do not log out, so the node keeps running) and remove
# the node account's session from the agent app's device list in your main account.
# Settings: OYA_CHECK optional path to a health-check command.
set -uo pipefail
[ "$(uname)" = "Darwin" ] || { echo "macOS only." >&2; exit 2; }
echo "This quits Claude in this account and removes its sign-in. The node keeps running."
printf 'Type YES to continue: '; read -r ANSWER
[ "$ANSWER" = "YES" ] || { echo "Cancelled."; exit 1; }
APP_DATA="$HOME/Library/Application Support/Claude"
osascript -e 'quit app "Claude"' >/dev/null 2>&1; sleep 3
pkill -x -u "$(id -u)" Claude 2>/dev/null; sleep 1
rm -rf "$APP_DATA"
if pgrep -x -u "$(id -u)" Claude >/dev/null || [ -d "$APP_DATA" ]; then
  echo "❌ Claude is still open or its data remains. Quit it and run this again."; exit 1
fi
echo "✅ Claude closed and signed out."
osascript -e 'quit app "Safari"' >/dev/null 2>&1 && echo "✅ Safari closed."
echo "Login items (review; remove anything unexpected in System Settings > General > Login Items):"
ITEMS="$(osascript -e 'tell application "System Events" to get the name of every login item' 2>/dev/null)"
echo "  ${ITEMS:-none}"
CHECK_STATUS=0
if [ -n "${OYA_CHECK:-}" ] && [ -x "$OYA_CHECK" ]; then "$OYA_CHECK" || CHECK_STATUS=$?; fi
echo "Next: switch users from the Apple menu (do not log out), then remove this account's session in the agent app."
exit "$CHECK_STATUS"
