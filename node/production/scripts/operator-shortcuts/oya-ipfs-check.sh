#!/bin/bash
# oya-ipfs-check: read-only check of which network addresses the bundled Kubo announces.
# Usage: oya-ipfs-check.sh
# Lists announced addresses and flags any direct public IP address (one not
# reached through a /p2p-circuit relay).
# Exit codes: 0 none found, 1 direct public IP found, 2 inconclusive (Kubo could not
# be read, no addresses, or addresses such as DNS names that cannot be classified
# without a lookup). Exit 1 always means a public address was actually seen.
# Peers that connect directly can still see the connecting address; this only
# checks what Kubo announces.
# Settings: OYA_ENV points to the saved compose.env
#   (default: $HOME/oya-private/local-inbox-node/compose.env).
set -euo pipefail
OYA_ENV="${OYA_ENV:-$HOME/oya-private/local-inbox-node/compose.env}"
[ -r "$OYA_ENV" ] || { echo "Cannot read $OYA_ENV. Set OYA_ENV to your saved compose.env." >&2; exit 2; }
# shellcheck source=/dev/null
. "$OYA_ENV"
ADDRS="$(docker compose exec -T ipfs ipfs id -f='<addrs>\n')" || { echo "⚠️ Inconclusive: could not read Kubo addresses. Is IPFS running?" >&2; exit 2; }
printf '%s\n' "$ADDRS" | python3 -c '
import ipaddress, sys
direct, unknown, relay, private = [], [], 0, 0
for line in filter(None, map(str.strip, sys.stdin)):
    if "/p2p-circuit" in line:
        relay += 1; continue
    parts = line.split("/")
    if len(parts) > 2 and parts[1] in ("ip4", "ip6"):
        try:
            ip = ipaddress.ip_address(parts[2])
        except ValueError:
            unknown.append(line); continue
        if ip.is_global:
            direct.append(line)
        else:
            private += 1
    else:
        unknown.append(line)
if not (direct or unknown or relay or private):
    print("⚠️ Inconclusive: Kubo reported no addresses, so nothing was checked."); sys.exit(2)
print(f"Relay addresses: {relay}. Private addresses: {private}. Direct public: {len(direct)}. Unclassified: {len(unknown)}.")
for a in direct:
    print("  public: " + a)
for a in unknown:
    print("  unclassified: " + a)
if direct:
    print("❌ Kubo announces a direct public address."); sys.exit(1)
if unknown:
    print("⚠️ Inconclusive: some announced addresses could not be classified (for example DNS names)."); sys.exit(2)
print("✅ Kubo announces no direct public address.")
'
