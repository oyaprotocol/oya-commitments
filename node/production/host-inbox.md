# Host the PostgreSQL inbox

For full participation in the public testnet, we recommend adding [designated Mycelium senders](peers/README.md#identify-mycelium-senders) to `allowedSigners` in `inbox.json` and the worker’s `node.json`. In Ledger mode, your node pays gas for their jobs. [Registry-wide reception](peers/receive.md) grants publication rights to every listed address.

The inbox is a small Oya HTTP service backed by ordinary PostgreSQL. Host it on a VM, a container platform, a home server with reachable HTTPS, or another location you control. PostgreSQL can be in the same Compose stack or on a separate self-hosted/managed service. The local Oya worker needs only outbound HTTPS to the inbox, with no tunnel or direct database access. This guide replaces cloud-hosted node deployment as the default architecture.

To have an agent provision and verify this setup using secure credential references, start with [Deploy with an agent](deploy-with-agent.md). Provider tokens and application runtime secrets have separate storage and access requirements.

The inbox stores signed message bodies, job status, and transaction checkpoints. Treat its database and worker token as trusted infrastructure. A database administrator can alter execution state; this is not an untrusted queue protocol. Keep node, deployer, and agent private keys off this host. PostgreSQL contains prepared signed Ledger transactions, which can be broadcast, but cannot authorize other transactions without the node key.

This guide uses the published [current image and deployment bundle](https://github.com/oyaprotocol/oya-commitments/releases/latest). Use the same release for the [local worker](run-locally.md). Its templates include the [default deployed Sepolia Ledger](README.md#deployed-sepolia-ledger); replace the public-node placeholder and client allowlist as described below.

## Prepare the host

The download selects a release once. On the other host, set `OYA_NODE_RELEASE` to that tag in the install shell without exporting it.

Use Linux Docker/Compose 2.30+, Bash or zsh, `curl`, and `tar` as a non-root operator. The published Oya image is Linux amd64; an ARM host needs amd64 emulation or an [optional native source build](run-locally.md#optional-source-build). You need a DNS hostname pointing to the inbox host and inbound TCP 80/443 for Caddy. Restrict administrative access through your normal host controls. Do not expose PostgreSQL port 5432 publicly. Keep the funded signing key on the local node. Check your bundle for the `publication` service before assuming the inbox keeps a second copy.

Use a separate terminal from the local worker, including when both roles share a device. Download and extract the public bundle on this host; no source checkout or build tools are required. These are first-install commands: choose new directories and stop if a command fails. If this host already has the matching bundle from the local-worker setup, set the bundle/image/platform exports below to those existing values instead of downloading it again.

```sh
docker version
docker compose version
OYA_NODE_RELEASE="${OYA_NODE_RELEASE:-$(curl -fsSL https://github.com/oyaprotocol/oya-commitments/releases/latest/download/release.txt | sed -n 's/^Git tag: //p')}"
: "${OYA_NODE_RELEASE:?Could not resolve a release tag}"
export OYA_BUNDLE_DIR="$HOME/oya-bundles/$OYA_NODE_RELEASE"
umask 077
mkdir -p "$(dirname "$OYA_BUNDLE_DIR")"
mkdir "$OYA_BUNDLE_DIR"
curl -fL \
  "https://github.com/oyaprotocol/oya-commitments/releases/download/$OYA_NODE_RELEASE/oya-$OYA_NODE_RELEASE.tar.gz" \
  -o "$OYA_BUNDLE_DIR/oya-$OYA_NODE_RELEASE.tar.gz"
```

Before extracting, run `shasum -a 256 "$OYA_BUNDLE_DIR/oya-$OYA_NODE_RELEASE.tar.gz"` on macOS or `sha256sum "$OYA_BUNDLE_DIR/oya-$OYA_NODE_RELEASE.tar.gz"` on Linux. Compare the result with the archive SHA-256 in the release notes at `https://github.com/oyaprotocol/oya-commitments/releases/tag/$OYA_NODE_RELEASE`. Continue only if it matches.

```sh
tar -xzpf "$OYA_BUNDLE_DIR/oya-$OYA_NODE_RELEASE.tar.gz" -C "$OYA_BUNDLE_DIR"
export OYA_NODE_IMAGE="$(cat "$OYA_BUNDLE_DIR/node/production/image.txt")"
export OYA_NODE_PLATFORM=linux/amd64
docker pull --platform "$OYA_NODE_PLATFORM" "$OYA_NODE_IMAGE"
```

The image is pinned by digest in the bundle's `image.txt`; public downloads need no GHCR login. See the [release reference and checksum](release-image.md#published-deployment-release). The `-p` extraction flag preserves public file permissions under `umask 077`, including the Caddyfile mounted into the hardened proxy. Keep this guide, the Compose assets, and the image pin from the same release together.

In the same terminal, create private settings and select the inbox Compose files:

```sh
export OYA_INBOX_DIR="$HOME/oya-private/inbox"
export OYA_CONTAINER_USER="$(id -u):$(id -g)"
export OYA_PUBLIC_HOSTNAME=inbox.example.com
export COMPOSE_PROJECT_NAME=oya-inbox
export COMPOSE_FILE="$OYA_BUNDLE_DIR/node/production/inbox/compose.yaml:$OYA_BUNDLE_DIR/node/production/inbox/compose.postgres.yaml:$OYA_BUNDLE_DIR/node/production/inbox/compose.https.yaml:$OYA_INBOX_DIR/image.yaml"
umask 077
mkdir -p "$(dirname "$OYA_INBOX_DIR")"
mkdir -m 700 "$OYA_INBOX_DIR"
cp "$OYA_BUNDLE_DIR/node/production/inbox/inbox.example.json" "$OYA_INBOX_DIR/inbox.json"
cat > "$OYA_INBOX_DIR/image.yaml" <<'YAML'
services:
  inbox:
    platform: ${OYA_NODE_PLATFORM:?Set OYA_NODE_PLATFORM}
YAML
```

Use your actual hostname and a new private directory outside shared/cloud-synced folders. The override selects the Oya image's platform; PostgreSQL and Caddy use their native platforms. Keep the bundle location and project name stable because the project owns database and TLS volumes. If this is an existing installation, source its saved `compose.env` instead of repeating initialization or regenerating secrets. Save the selected settings in the start step below, after choosing the database option.

Edit `inbox.json`. Set the target name and replace the sample public agent allowlist with approved client addresses from the [local guide](run-locally.md). For **default Sepolia Ledger mode**, use this execution identity, matching the worker:

```json
"execution": {
  "mode": "ledger",
  "chainId": 11155111,
  "ledgerContract": "0xe6DeB4B3c31E15DBeA0f932830e2f20Ba2EddAa3",
  "nodeAddress": "REPLACE_WITH_PUBLIC_NODE_ADDRESS"
}
```

Replace `REPLACE_WITH_PUBLIC_NODE_ADDRESS` with the dedicated funded Sepolia node signer's **public address**. Keep its private key on the worker. See the [canonical target and verification evidence](README.md#deployed-sepolia-ledger).

To opt out of onchain logging, use `execution: {"mode":"ipfs"}` instead and the matching IPFS-only worker configuration. Remove chain, contract, and node-address fields entirely; IPFS mode rejects Ethereum fields. Configure the client allowlist in both roles.

A target's execution identity is immutable in the database. Ordinary upgrades preserve it. For a requested [switch from IPFS-only to Sepolia](upgrade-node.md#switch-from-ipfs-only-to-sepolia), reconcile pending jobs and use a new target on both hosts. The worker rejects mismatched execution identities, signatures, or local allowlists.

### Hosted publication store (source builds)

The hosted inbox enables [read-only Mycelium evidence](inbox-api.md#mycelium-evidence-reads) automatically when its Sepolia Ledger address is a designated sender in the bundled registry. Set `"myceliumEvidence": false` in `inbox.json` to disable it or `true` to enable it explicitly on a hosted Ledger inbox. The existing HTTPS proxy forwards this route. Keep the Kubo RPC private. Readers can cause outbound IPFS fetches for public CIDs. Monitor bandwidth and repository space. Read access is independent of sender grants and report writes.

The inbox Compose stack starts a public Kubo peer with its own identity and a new `publication-data` volume. Allow TCP and UDP 4001 for swarm traffic. Never expose the admin API (5001) or gateway (8080). Keep unrelated containers off the publication networks. The cloud operator can see the worker’s source IP. The matching worker runs Kubo offline. Put the public peer on a separate network to keep the home address out of swarm traffic.

When the worker checkpoints a new signed message CID over authenticated HTTPS, the inbox verifies the leased job again. It reproduces the signed envelope from PostgreSQL, checks the CID before sending bytes to Kubo, then checks the recursive pin and reads back the bytes. This happens before Ledger submission, so a reverted transaction can still leave a public message. Queue metadata, signed transactions and unrelated local blocks are not copied. A resumed unsigned job repeats this check before signing or reporting success. Signed recovery uses the original transaction even if the store is down.

With [report writes](inbox-api.md#mycelium-report-writes) enabled, an approved worker can also send a frozen Mycelium report to the public peer. Treat the worker token as permission to publish and consume disk. The host checks the report identity and CID but cannot enforce the local supervisor’s approval. Monitor space and protect the token.

## Choose PostgreSQL hosting

For the bundled private-network PostgreSQL service, set `"databaseTls": false` in `inbox.json`; the default example requires verified TLS. Generate fresh database and worker credentials without printing them:

```sh
docker run --rm --network none --platform "$OYA_NODE_PLATFORM" --user "$OYA_CONTAINER_USER" \
  --mount "type=bind,src=$OYA_INBOX_DIR,dst=/private" \
  --entrypoint node "$OYA_NODE_IMAGE" -e '
const fs = require("node:fs"), crypto = require("node:crypto");
const password = crypto.randomBytes(32).toString("hex");
const workerToken = crypto.randomBytes(32).toString("base64url");
const save = (name, value) => fs.writeFileSync("/private/" + name, value, {mode: 0o600, flag: "wx"});
save("postgres-password", password + "\n");
save("inbox-secrets.json", JSON.stringify({databaseUrl: "postgres://oya:" + password + "@postgres:5432/oya", workerToken}) + "\n");
save("worker-secrets.json", JSON.stringify({workerToken}) + "\n");
'
chmod 600 "$OYA_INBOX_DIR/inbox.json"
```

Copy only `worker-secrets.json` to the operator's local node using a trusted channel. Protect it like a credential: it authorizes claiming jobs and reporting results. Keep database credentials exclusively on the inbox host. The initialization command refuses existing files; inspect partial output after a failure instead of overwriting existing credentials.

For **your own PostgreSQL service**, omit the bundled database overlay:

```sh
export COMPOSE_FILE="$OYA_BUNDLE_DIR/node/production/inbox/compose.yaml:$OYA_BUNDLE_DIR/node/production/inbox/compose.https.yaml:$OYA_INBOX_DIR/image.yaml"
```

Use a dedicated empty database and account allowed to create and update its own tables and indexes. PostgreSQL 17 is covered by the integration tests. Generate the files above, then edit only `databaseUrl` in `inbox-secrets.json` to the supplied connection URL; the unused `postgres-password` file is not mounted without the overlay. Percent-encode special characters in URL passwords. Keep `databaseTls: true` for remote databases. Do not add URL query options such as `sslmode`: they are rejected to prevent overriding TLS verification.

If your provider uses a private CA, add `"databaseCaFile": "/run/secrets/postgres-ca.pem"` to `inbox.json`, mount that CA file read-only with a private Compose override, and add the override to `COMPOSE_FILE`. Otherwise the standard trusted CAs are used. Verify hostname and certificate validity. Use the provider's direct PostgreSQL endpoint or a session-compatible connection service that supports transactions and schema creation. The app keeps up to five connections per inbox process, uses parameterized queries, and requires durable database commits. Do not disable PostgreSQL `fsync` or use asynchronous failover that may lose acknowledged transaction checkpoints.

The inbox schema now uses a report table, a lease counter on the target and a PL/pgSQL trigger. Use a supported PostgreSQL version with `CREATE OR REPLACE TRIGGER` and a role that owns the inbox tables and can alter them and create functions and triggers. Initialization applies the schema even when report writes are disabled, so an older worker cannot take a lease past a pending reservation. Before upgrading, stop writers, back up the database and verify the migration on an isolated copy. Before approving a report, run `SHOW transaction_isolation` as the inbox role and confirm `read committed`. Otherwise the reservation fails after the report may already be public on IPFS. Keep pending report records when restoring or changing versions.

## Start and check

If port 8788 is in use, set `OYA_INBOX_PORT` in this shell to a free host port. Save it with the selected image, paths, and database/HTTPS overlays. Include any other settings your Compose overrides need.

```sh
{
  printf 'export OYA_BUNDLE_DIR=%q\n' "$OYA_BUNDLE_DIR"
  printf 'export OYA_NODE_IMAGE=%q\n' "$OYA_NODE_IMAGE"
  printf 'export OYA_NODE_PLATFORM=%q\n' "$OYA_NODE_PLATFORM"
  printf 'export OYA_INBOX_DIR=%q\n' "$OYA_INBOX_DIR"
  printf 'export OYA_CONTAINER_USER=%q\n' "$OYA_CONTAINER_USER"
  printf 'export OYA_PUBLIC_HOSTNAME=%q\n' "$OYA_PUBLIC_HOSTNAME"
  printf 'export OYA_INBOX_PORT=%q\n' "${OYA_INBOX_PORT:-8788}"
  printf 'export COMPOSE_PROJECT_NAME=%q\n' "$COMPOSE_PROJECT_NAME"
  printf 'export COMPOSE_FILE=%q\n' "$COMPOSE_FILE"
} > "$OYA_INBOX_DIR/compose.env"
chmod 600 "$OYA_INBOX_DIR/compose.env"
source "$OYA_INBOX_DIR/compose.env"
docker compose config --quiet
docker compose pull
docker compose up -d --wait --wait-timeout 120
curl -fsS "http://127.0.0.1:${OYA_INBOX_PORT:-8788}/healthz"
docker compose logs -f --tail 100 inbox proxy
```

Stop the foreground log viewer with Ctrl-C to continue. In a later terminal, run `source "$HOME/oya-private/inbox/compose.env"` first (adjust the path if needed), then use `docker compose stop` / `docker compose start` to stop or resume the existing stack.

The inbox initializes its versioned tables on startup and refuses an existing target with different execution settings. Local health reports database connectivity. The public proxy intentionally exposes only `/v1/jobs`, `/v1/status`, and authenticated `/v1/worker/*`; `/healthz` is private. Each HTTP call is short: agents submit/status-check, and workers claim, renew, checkpoint, and complete. Blockchain waits run locally, outside any proxy request deadline. The default worker polls every five seconds; budget for that background traffic as well as messages.

Use the client in the local guide to submit while the worker is stopped, observe `queued`, start it, and observe `published` or `logged`. This proves the complete external path. On a container platform, deploy the same image with entrypoint `node /app/src/inbox/main.mjs` and arguments `/config/inbox.json /run/secrets/inbox.json`, mount the two files, and terminate HTTPS with your chosen platform. No Cloudflare, DigitalOcean, or other provider SDK is required.

### Check a hosted copy (source builds)

A failed hosted write leaves the checkpoint unsaved. Check `docker compose ps publication` promptly: retries can exhaust the job’s attempt limit.

Kubo can still list a recursive pin after the block is lost or damaged. After a successful job, set `OYA_MESSAGE_CID` to the CID from job status. On the inbox host, check the pin and verify the local block against the SHA-256 digest in that CID. Keep the read offline so another peer can’t supply a missing block.

```sh
docker compose exec -T publication sh -eo pipefail -c '
  pin=$(ipfs --offline pin ls --type=recursive -- "$1")
  [ "$pin" = "$1 recursive" ] || { echo "Expected a recursive pin" >&2; exit 1; }
  expected=$(ipfs --offline cid format -b base16 -f "%c:%h:%D" -- "$1")
  actual=$(ipfs --offline block get -- "$1" | sha256sum)
  [ "$expected" = "raw:sha2-256:${actual%% *}" ] || { echo "Block does not match CID" >&2; exit 1; }
  echo "$1: recursive pin and matching local bytes"
' check "${OYA_MESSAGE_CID:?}"
```

Require exit 0 and the confirmation for your CID. On failure, check the Compose project, `publication-data` volume and CID. Preserve the job and any good copies. Don’t resubmit the job to repair storage.

To test public access separately, run `docker compose exec -T publication ipfs id` on the host. Copy its public TCP 4001 multiaddress, including `/p2p/` and the peer ID.

1. On another network, use a disposable machine with a fresh Kubo repository. Allow outbound traffic only to that IP and TCP port, plus loopback. A default reader might fetch another replica instead.
2. Run `ipfs init --empty-repo --profile=test,announce-off`, then `ipfs config Routing.Type none` and `ipfs daemon`. In another shell on that machine, check that `ipfs swarm peers` is empty.
3. Set `HOST_ADDR` to the copied multiaddress and `OYA_MESSAGE_CID` to the job’s CID. Run `ipfs swarm connect "$HOST_ADDR"`. Check that `ipfs swarm peers` lists only the hosted peer at that address.
4. In an empty directory, run `ipfs --timeout=12s block get "$OYA_MESSAGE_CID" > hosted.block`. Require a successful exit and compare the bytes with the original signed envelope. If the address is missing or retrieval fails, check port forwarding, firewall rules and Kubo announcements before relying on the hosted copy.

## Retention, recovery, and migration

For the hosted publication store, monitor disk usage. Pins survive inbox pruning. Back up the stopped volume separately from PostgreSQL. Never mount an existing worker repository here. For an existing home-only installation, [stage both hosts and verify historical copies](upgrade-node.md#migrate-to-hosted-publication) before changing the saved selection.

Before disconnecting an existing home store, account for every publication you intend to keep, including interrupted jobs, pruned history and Mycelium reports. Completed jobs and signed recovery do not backfill the hosted store. A historical `published` result can refer to the only copy at home.

For each approved CID, run the [hosted pin and offline digest check](#check-a-hosted-copy-source-builds). Then compare an offline read from the hosted store with the original bytes. If the inventory is incomplete or a check fails, stop the migration. Preserve the home volume, queue, signing history and original transaction. Never replay a job to copy its data.

Capacity defaults to 10,000 retained jobs per target (`maxJobs`, configurable up to 1,000,000). New submissions receive 429 at capacity; exact duplicate jobs still return their existing status. Each message is at most 8 KiB of text and each API request at most 64 KiB. A shared 240 requests/minute public API limit includes rejected requests; add provider/proxy rate controls if needed. The worker API is authenticated separately. Sender signatures bind the target, ID, deadline, and message. A copied envelope cannot authorize a fresh job ID.

One job runs per target. Leases normally last 60 seconds and are renewed during work. Lease expiry makes the same in-progress job claimable again; it never lets later jobs bypass an unresolved Ledger transaction. CID and signed transaction checkpoints are immutable. Ten failed execution attempts before a transaction exists stop that job; after a transaction exists, recovery continues against the same hash. See the [API state and recovery details](inbox-api.md).

New client jobs default to a seven-day deadline. Terminal records remain for seven more days after that deadline, roughly fourteen days from preparation for default jobs, and longer until pruning runs. Review `maxJobs`, disk space and pruning frequency for that retention window. Keep terminal job records until after their signed expiry to prevent replay. The explicit prune command removes only terminal records whose deadline passed more than seven days ago:

```sh
docker compose run --rm --no-deps inbox /config/inbox.json /run/secrets/inbox.json prune
```

Schedule that command with your chosen scheduler if appropriate; it is not scheduled automatically. Pending/processing jobs are never pruned. Status becomes unavailable for pruned records, so archive completed results first if long-term history matters. Monitor database size, pending count, oldest job age, disk space, backups, and retry events. No automatic fee replacement, queue cancellation, or administration UI is included.

### Back up the bundled database

To [verify the copy](#verify-a-backup-copy), record a completed job that is still in the inbox: its target, request ID, status and any CID or transaction hash. Keep the record with your private backup notes.

With the inbox `compose.env` loaded, set `backup_root` to a private directory for the bundled database backups. Each run writes to a new subdirectory and leaves earlier dumps intact:

```sh
umask 077
backup_root="$HOME/oya-private/backups"
mkdir -p "$backup_root" &&
  backup_dir=$(mktemp -d "$backup_root/oya-inbox.XXXXXXXX") &&
  docker compose exec -T postgres pg_dump -U oya -d oya -Fc > "$backup_dir/inbox.partial" &&
  docker compose exec -T postgres pg_restore --list < "$backup_dir/inbox.partial" > /dev/null &&
  mv "$backup_dir/inbox.partial" "$backup_dir/oya-inbox.dump" &&
  printf 'Backup: %s\n' "$backup_dir/oya-inbox.dump"
```

Copy the printed `.dump` to protected storage on another device. A `.partial` file is an unfinished attempt. Back up settings and credentials separately.

Provider backups are also suitable if they preserve the required recovery point. Never delete `postgres-data` during an update. Changing `postgres-password` on disk does not rotate an already initialized PostgreSQL account; rotate the database account and connection secret together.

### Verify a backup copy

A readable catalog does not prove the job data can be restored. On the recovery device, use a local Docker daemon with protected storage and enough space for the restored database. Restore only a trusted dump: it can execute SQL. Keep restore errors private because they can include row data.

Set `dump` to the copied `.dump` file and `pg_image` to the full digest-pinned PostgreSQL `image:` from the matching bundle's [database overlay](inbox/compose.postgres.yaml). Set `target` and `request_id` from your backup notes.

```sh
job_sql="SELECT target, request_id, status, cid, transaction_data->>'transactionHash'
         FROM oya_inbox_jobs WHERE target = :'target' AND request_id = :'id';"
docker run --rm -i --name oya-inbox-restore-drill --network none --log-driver none --user postgres "${pg_image:?}" sh -ec '
  initdb --auth-local=peer --auth-host=reject >/dev/null
  pg_ctl -l /dev/null -o "-c listen_addresses=" -w start >/dev/null
  createuser oya
  createdb --template=template0 --owner=oya oya
  pg_restore --exit-on-error -d oya
  row=$(printf "%s\n" "$1" | psql -Xt --csv -d oya -v ON_ERROR_STOP=1 -v target="$2" -v id="$3")
  [ -n "$row" ] || { echo "Job not found in backup" >&2; exit 1; }
  printf "%s\n" "$row"
' restore "$job_sql" "${target:?}" "${request_id:?}" < "${dump:?}"
```

The output is one CSV row: target, request ID, status, CID and transaction hash. An empty checkpoint field means none was saved. Mark the drill successful only if the command succeeds and the row matches your record. On normal exit, Docker removes the drill container and its anonymous database volume.

If the drill is interrupted or Docker reports that the name is already in use, check `docker ps -a --filter name=oya-inbox-restore-drill --format '{{.ID}} {{.Names}} {{.Status}}'` once Docker is available. If you recognize the container as your interrupted drill, stop it by ID if running. If that container is stopped but still present, use `docker rm -v <container-id>` on it only.

### Upgrade or migrate the live database

For an upgrade, follow [Verified release upgrades](upgrade-node.md). Review migration notes, preview both roles, stop all workers, then apply the inbox upgrade with the explicit coordination acknowledgement. The helper verifies the selected image/bundle, retains configuration and storage, takes and checks a PostgreSQL dump while the inbox is stopped, and recreates only the application service. Check inbox health, public HTTPS and existing job state before applying/resuming workers at the same release. External databases and schema/storage migrations need a separate reviewed procedure. An older image cannot undo an incompatible database migration.

Stop all workers before moving or restoring the database. An older snapshot can omit a transaction that was already broadcast and thereby lose replay protection. Reconcile chain activity and checkpoints before resuming; never clear unknown transactions by deleting rows. For a host migration, stop workers, take a final consistent backup, restore it, move the inbox configuration/token, update DNS or worker URL, verify status, then resume one worker. Preserve the target and its execution identity. Back up/move IPFS storage separately when moving the local node.

The [historical Droplet guide](deploy-droplet.md) is retained for existing installations. New deployments should host only this inbox/database infrastructure remotely, with Oya execution and keys on the local device.
