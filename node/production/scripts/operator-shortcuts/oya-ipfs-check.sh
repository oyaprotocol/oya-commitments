#!/bin/bash
# oya-ipfs-check: read-only check of which network addresses the bundled Kubo announces.
# Usage: oya-ipfs-check.sh
# Lists announced addresses and flags any direct public IP address (one not
# reached through a /p2p-circuit relay). Peers that connect directly can still
# see the connecting address; this only checks what Kubo announces.
# Settings: OYA_ENV points to the saved compose.env
#   (default: $HOME/oya-private/local-inbox-node/compose.env).
set -euo pipefail
OYA_ENV="${OYA_ENV:-$HOME/oya-private/local-inbox-node/compose.env}"
[ -r "$OYA_ENV" ] || { echo "Cannot read $OYA_ENV. Set OYA_ENV to your saved compose.env." >&2; exit 2; }
# shellcheck source=/dev/null
. "$OYA_ENV"
ADDRS="$(docker compose exec -T ipfs ipfs id -f='<addrs>\n')" || { echo "IPFS is not running." >&2; exit 1; }
printf '%s\n' "$ADDRS" | python3 -c '
import ipaddress, sys
direct, relay = [], 0
for line in filter(None, map(str.strip, sys.stdin)):
    if "/p2p-circuit" in line:
        relay += 1; continue
    parts = line.split("/")
    if len(parts) > 2 and parts[1] in ("ip4", "ip6"):
        ip = ipaddress.ip_address(parts[2])
        if ip.is_global:
            direct.append(line)
print(f"Relay addresses: {relay}. Direct public addresses: {len(direct)}.")
for a in direct:
    print("  " + a)
if direct:
    print("❌ Kubo announces a direct public address."); sys.exit(1)
print("✅ Kubo announces no direct public address.")
'
