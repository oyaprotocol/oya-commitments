#!/bin/bash
# oya-inbox: read-only status of a hosted inbox, run on the inbox host.
# Usage: oya-inbox.sh
# Shows three things: whether the inbox answers its private /healthz, which
# senders inbox.json allows, and which senders were turned away recently.
# "Turned away" comes from job_rejected log lines, which inbox releases that
# include this change write when they refuse a submitted job. A sender address
# is shown only when its signature proved it; other refusals are counted as
# unverified.
# Exit codes: 0 healthy, 1 not healthy, 2 settings or inbox.json unreadable.
# A log that cannot be read is reported but does not change the exit code.
# Settings:
#   OYA_ENV          saved compose.env (default: $HOME/oya-private/inbox/compose.env)
#   OYA_INBOX_CONFIG inbox.json (default: $OYA_INBOX_DIR/inbox.json)
#   OYA_INBOX_SINCE  how far back to read logs (default: 336h, 14 days)
set -uo pipefail
OYA_ENV="${OYA_ENV:-$HOME/oya-private/inbox/compose.env}"
[ -r "$OYA_ENV" ] || { echo "Cannot read $OYA_ENV. Set OYA_ENV to your saved inbox compose.env." >&2; exit 2; }
# shellcheck source=/dev/null
. "$OYA_ENV"
CONFIG="${OYA_INBOX_CONFIG:-${OYA_INBOX_DIR:-}/inbox.json}"
[ -r "$CONFIG" ] || { echo "Cannot read $CONFIG. Set OYA_INBOX_CONFIG to your inbox.json." >&2; exit 2; }
SINCE="${OYA_INBOX_SINCE:-336h}"
[[ "$SINCE" =~ ^[0-9]{1,5}[mh]$ ]] || { echo "OYA_INBOX_SINCE must look like 336h or 90m." >&2; exit 2; }
URL="http://127.0.0.1:${OYA_INBOX_PORT:-8788}/healthz"
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
CODE="$(curl -sS --max-time 5 -o "$WORK/health" -w '%{http_code}' "$URL" 2>/dev/null)" || CODE=000
LOGS_OK=1
docker compose logs --no-color --no-log-prefix --since "$SINCE" inbox > "$WORK/logs" 2>/dev/null || LOGS_OK=0
python3 - "$CODE" "$WORK/health" "$CONFIG" "$WORK/logs" "$LOGS_OK" "$SINCE" "$URL" <<'PY'
import collections, json, re, sys
code, health_path, config_path, logs_path, logs_ok, since, url = sys.argv[1:]
address = re.compile(r'^0x[0-9a-f]{40}$')
try:
    with open(config_path) as handle:
        config = json.load(handle)
    allowed = config.get('allowedSigners') if isinstance(config, dict) else None
    if not isinstance(allowed, list):
        raise ValueError
except (OSError, ValueError):
    print(f'Cannot read allowedSigners from {config_path}.', file=sys.stderr)
    sys.exit(2)
try:
    with open(health_path) as handle:
        health = json.load(handle)
except (OSError, ValueError):
    health = None
healthy = code == '200' and isinstance(health, dict) and health.get('status') == 'ready'
target = health.get('target') if isinstance(health, dict) and isinstance(health.get('target'), str) else 'unknown'
if code == '000':
    print(f'❌ Inbox is not answering at {url}. Check: docker compose ps')
elif healthy:
    print(f'✅ Inbox is healthy. Target: {target}.')
else:
    print(f'❌ Inbox answered HTTP {code} but is not ready. Check: docker compose logs inbox')
shown = [s.lower() for s in allowed if isinstance(s, str) and address.match(s.lower())]
print(f'Allowed senders ({len(shown)}):')
for signer in shown:
    print(f'  {signer}')
if isinstance(config, dict) and config.get('peers'):
    print('  Plus publishers from the configured peer directory.')
window = f'{since[:-1]} {"hours" if since.endswith("h") else "minutes"}'
if logs_ok != '1':
    print(f'Turned away (last {window}): unknown, the inbox log could not be read.')
    sys.exit(0 if healthy else 1)
senders, unverified, total = collections.Counter(), 0, 0
with open(logs_path, errors='replace') as handle:
    for line in handle:
        start = line.find('{')
        if start < 0:
            continue
        try:
            record = json.loads(line[start:])
        except ValueError:
            continue
        if not isinstance(record, dict) or record.get('event') != 'job_rejected':
            continue
        total += 1
        sender = record.get('sender')
        if isinstance(sender, str) and address.match(sender):
            senders[(sender, record.get('reason') == 'sender_not_allowed')] += 1
        else:
            unverified += 1
if not total:
    print(f'Turned away (last {window}): none logged.')
else:
    people = len({sender for sender, _ in senders})
    print(f'Turned away (last {window}): {total} message(s), {people} known sender(s).')
    for (sender, not_allowed), count in senders.most_common(20):
        why = 'not on the allowed list' if not_allowed else 'allowed, but the job was invalid or expired'
        print(f'  {sender}: {count} ({why})')
    if unverified:
        print(f'  Unverified senders: {unverified}')
sys.exit(0 if healthy else 1)
PY
