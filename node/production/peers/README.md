# Testnet peer registry

`testnet-directory.json` is the public address book maintained through reviewed PRs to `oyaprotocol/oya-commitments`. We trust the addresses and endpoints accepted into this repository. Enroll only real nodes with confirmed public routing information.

To route a message, supply the public Ethereum `nodeAddress` and the HTTPS `url` ending in `/v1/jobs`. The optional `mycelium` flag designates a daily sender. Example (not an enrolled node):

```json
[
  {
    "nodeAddress": "0x1111111111111111111111111111111111111111",
    "url": "https://node.example/v1/jobs"
  }
]
```

To add, remove or update a node, edit the list and open a normal PR. Include only public routing information, never keys, worker tokens or private service URLs. There are no registry revisions, hashes, enrollment proofs or custom CI gates.

## Optional Kubo routes for replication

Run the replica as a separate process. The worker does not start it. Omit `kubo` to keep a node unlisted for direct connections, for example on a home network. Its Ethereum address still counts for publisher eligibility. A node without a listed route can connect outbound and exchange data both ways.

Only publish routes with the operator’s consent. Alongside `nodeAddress` and `url`, add a `kubo` field whose value looks like this (replace the placeholders):

```json
{
  "peerId": "<public Kubo peer ID>",
  "addrs": ["/ip4/<public IPv4>/tcp/4001", "/ip6/<public IPv6>/udp/4001/quic-v1"]
}
```

Copy the bare base58 ID from `ipfs id` (SHA-256 or inline Ed25519 or secp256k1). Supply one to four canonical public IP transport paths with decimal ports 1–65535. Use TCP or UDP with QUIC v1. Omit `/p2p/…`. Keep each node address, ID and route unique in the snapshot. The module checks the whole snapshot before dialing. An inbox URL is not a swarm route.

Select reviewed **Oya addresses** in `peerNodes`. Each must have a route. An empty list disables managed peering. The module skips itself, adds missing IDs and leaves existing entries alone. After changing routes, review the new snapshot and stop the old watcher. Its runtime entries can persist until Kubo restarts. Check `Peering.Peers` separately for operator-managed settings. Keep the administrative API on loopback.

A connecting IP is visible to the peer. Kubo can learn other addresses for that identity. Public routing can advertise pinned CIDs, your peer ID and addresses by default. To try a Ledger CID, a reader can connect to listed peers and request the CID through Kubo. The directory does not say who has it. A public read can use another provider.

### Set up a separate replica

Use a matching build with `src/replication/main.mjs` and the reviewed registry. Keep the checkout and replica settings private. Work in the [hosted inbox project](../host-inbox.md) with its saved environment. Check that `docker compose ps -q publication` gives exactly one healthy container on the expected repository. Set `KUBO_ID` to that container ID. Compare the peer ID from `docker compose exec -T publication ipfs id -f='<id>'` against your installation record. Never use the offline home peer or expose the admin API.

Set `REPLICA_SETTINGS` to the absolute path of a private JSON file outside the bundle. The image’s non-root user must own the single-link, mode-0600 file inside the container. Set `localPeerId` to the approved hosted peer ID, `peerNodes` to the selected registry addresses (or `[]`), and `startBlock` to the inclusive start of history. A later start omits older messages. Set positive integer limits `maxEvents` for journal positions and `maxPinnedBytes` for unique message bytes. Leave additional disk space for other pins, the journal and Kubo itself. In `evidence`, use `chainId` and `ledgerContract` from the bundled `src/defaults.mjs`, a trusted Sepolia `rpcUrl` supporting finalized blocks and `ipfsUrl` set to `http://127.0.0.1:5001`. Do not pass worker or signing credentials. The whole selected directory determines eligible publishers even with no selected connections. The image supplies the default. To use a newer snapshot, [check it before setup or restart](#update-replica-routes-without-a-new-image).

**First setup only:** choose an unused Docker volume name, create it with `docker volume create NAME` and record it as `REPLICA_VOLUME`. Set `ACTION=init` for this invocation only. It checks the local peer and creates a new directory and journal. Expect `{"initialized":true}`. If interrupted, preserve the volume and inspect it before proceeding. Never initialize a substitute for missing state.

**Resume:** use the recorded volume. If you restored either store, [check both copies](#check-a-restored-replica-before-resuming) **before** running a writer. Set `ACTION=once` for a single scan page and up to 32 work items. Use `ACTION=run` to continue in the foreground. Stop with Ctrl-C. Run the following command with the chosen action:

```sh
docker volume inspect "${REPLICA_VOLUME:?Set the recorded volume}" >/dev/null &&
docker run --rm --pull=never --read-only --cap-drop=ALL --security-opt=no-new-privileges:true \
  --network "container:${KUBO_ID:?Check the publication container}" --entrypoint=node \
  --mount "type=bind,src=${REPLICA_SETTINGS:?Set the private file},dst=/settings.json,readonly" \
  --mount "type=volume,src=$REPLICA_VOLUME,dst=/home/node" \
  "${OYA_NODE_IMAGE:?Load the matching image}" /app/src/replication/main.mjs \
  "${ACTION:?Select the replica action}" /settings.json /home/node/replica
```

### Update replica routes without a new image

Use a release with `check-directory`. This changes the replica only. It does not grant inbox access or update Mycelium senders. Keep the current settings and directory together for rollback.

1. In a trusted checkout of `oyaprotocol/oya-commitments`, fetch `main`. Set `REVIEWED_COMMIT` to the **full commit ID** of the approved change on that branch. Compare the entire file with your last approved snapshot, including identities, routes and membership. Confirm operator consent. Set `SNAPSHOT` to an unused absolute path in a private staging directory. From the repository root:

   ```sh
   (set -eC
    umask 077
    test "$(git rev-parse --verify "${REVIEWED_COMMIT:?}^{commit}")" = "$REVIEWED_COMMIT"
    git merge-base --is-ancestor "$REVIEWED_COMMIT" origin/main
    git show "$REVIEWED_COMMIT:node/production/peers/testnet-directory.json" > "${SNAPSHOT:?}"
    shasum -a 256 "$SNAPSHOT")
   ```

2. Record the commit and digest independently of the transferred file. A checksum binds your review to those bytes, not to an author. Transfer the unchanged JSON (at most 1 MiB) to the replica host. Set `SNAPSHOT` there. In a **copy** of the private settings, set `directorySha256` to the 64 lowercase hex digits and review `peerNodes`. Set `REPLICA_SETTINGS` to the copy. Both files need the same ownership and mode as the original settings. For a source run, put `replica-directory.json` next to the settings. For Docker use these mount targets:

   ```sh
   docker run --rm --pull=never --network none --read-only --cap-drop=ALL --security-opt=no-new-privileges:true \
     --entrypoint=node \
     --mount "type=bind,src=${REPLICA_SETTINGS:?},dst=/settings.json,readonly" \
     --mount "type=bind,src=${SNAPSHOT:?},dst=/replica-directory.json,readonly" \
     "${OYA_NODE_IMAGE:?}" /app/src/replication/main.mjs check-directory /settings.json
   ```

   Require exit 0 and compare `directorySha256`, `publishers` and `selected` with your review. If `directorySha256` is null, stop. The replica chose the image directory even if you mounted a snapshot. Check the digest in the settings copy. The offline check validates the snapshot and selection, not connectivity or journal compatibility. With a configured digest, a missing, changed or invalid file stops startup.

3. Before stopping the writer, compare the full sets of `nodeAddress` values in the current and proposed directories. A replacement can leave the count unchanged. For the image default, read `/app/peers/testnet-directory.json` in the running replica container. For an external directory, use the snapshot matching the running writer’s `directorySha256`.

   If the sets match, stop the writer. Back up the stopped journal and store together. Coordinate a hosted Kubo restart to discard old runtime peering. The replica only adds missing peer IDs, so `connected` can still mean the old route when an address changes. Check operator-managed `Peering.Peers`, then refresh `KUBO_ID` and verify the hosted identity. In the [replica command](#set-up-a-separate-replica), add the second `--mount` above for every writer invocation. Resume with `once` on the recorded volume. Check the exit code, fresh `observedAt`, digest, peer counts and scan progress before `run`. A failed startup may leave the previous status on disk.

   Adding or removing a publisher changes which history counts. The old journal refuses that change. For an approved membership change, preserve the old pair, budget for existing pins and a new scan, and initialize a **separate** journal on a new volume from the original start block. Run only one writer. Check gaps and reservations after backfill before claiming coverage.

4. To roll back, stop the writer, clear runtime peering as above and restore the prior settings, snapshot and matching journal selection. For the image default omit the digest and the extra mount. Preserve new pins and account for their space. Never initialize over a missing journal.

### Check which messages the replica has saved

`scan: caught_up` means the scanner reached the finalized block. `retention.missing: 0` means no **confirmed loss** awaits repair. Both can be true with only one of four messages pinned. Check `retention.counts` for unfinished work. `pinned` counts distinct copies at their last verification. `linked` events share those copies.

`retention.oldest` shows just one position. Check all three storage indicators under `retention` before changing a limit:

| Positive count | What to do |
| --- | --- |
| `lowSpace` | Check free space on the journal filesystem and headroom under Kubo’s `StorageMax`. Restore at least 128 KiB on each without removing pins. Leave room for new inbox messages too. |
| `capacityUnknown` | Restore access to filesystem and Kubo storage statistics. An unavailable reading does not establish that the disk is full. |
| `counts.capacity` | The message needs more bytes than remain in the shared allowance (`maxPinnedBytes` minus `reservedBytes`). Each distinct CID counts once, even while its pin is pending. Check `reservedBytes` and available disk space before raising `maxPinnedBytes` and resuming on the same volume. |

`spaceRetryDue` is the earliest retry for low or unknown space, in Unix milliseconds. An immediate `once` can leave both counts unchanged. Let `run` retry or use `once` when due. Check a newer snapshot for the resulting pins and any remaining waits.

A positive `counts.conflict` needs investigation, not a larger allowance. The replica keeps the reservation and stops retrying that CID. Two conflicting events can represent one reserved copy. Stop the writer and preserve the journal and repository together before checking the local bytes against the logged CID.

Read `error` separately from the scan’s `reason`. A stopped writer can report both `reason: event_limit` and `error: check_local_kubo`. `run` stops if the between-round identity check gets no reply or a different peer ID. Check that the hosted peer is reachable and still has the approved identity **before** changing limits or restarting. Raising the limit alone cannot fix a failed peer check. For `error: replica_stopped`, inspect the scan result and journal storage. Keep the writer stopped on `hash_conflict` until a trusted provider confirms the saved history.

After a clean stop (`error: null`), `scan: more` means the next page is still due. `scan: checking` means the writer stopped before it recorded the page result in the snapshot. Resume on the same volume in either case. If a start fails before opening the journal, the last snapshot is unchanged. Check the command’s exit status and `observedAt`.

With `event_limit`, check `events` against `maxEvents`. Two events for the same CID use two journal slots but share one byte reservation. If you lower `maxEvents` below `events`, the scan can still show `caught_up` until the next finalized page arrives. The scan then pauses with `event_limit` even if that page contains no events. Older repairs can still run. Allow room for existing events and the whole page before resuming. For `transaction_block_conflict`, keep the replica stopped. Check the reported transaction heights with a trusted provider before retrying the same range.

### Read replica status during hosted Kubo maintenance

You can read the last saved snapshot even while the hosted Kubo container is stopped. Use the matching image from the [inbox host environment](../host-inbox.md) and the existing replica state volume, **not** `publication-data` or a home repository. Set `REPLICA_VOLUME` to the recorded volume name. These commands assume the replica stored its private directory at `/home/node/replica` inside that volume.

```sh
docker volume inspect "${REPLICA_VOLUME:?Set the existing replica volume}" >/dev/null &&
docker run --rm --pull=never --network=none --read-only --cap-drop=ALL \
  --security-opt=no-new-privileges:true --entrypoint=node \
  --mount "type=volume,src=$REPLICA_VOLUME,dst=/home/node,readonly" \
  "${OYA_NODE_IMAGE:?Load the matching image}" /app/src/replication/main.mjs status /home/node/replica
```

`running` describes the writer at `observedAt` (Unix milliseconds). A running snapshot becomes stale after two missed one-minute heartbeats or if the clock reads earlier than `observedAt`. A stopped snapshot can show `stale: false`. Check the container independently. If status is unavailable, check the image and recorded volume.

### Recover after an abrupt stop

Even a recent snapshot with zero events can hide a committed reservation. Confirm the replica has stopped. Stop the other writers and `publication` before copying either store. Preserve the repository and **the entire replica directory**, including any `replica.sqlite-journal`. Never remove that file or pair it with another database. Compare [SHA-256 checksums for `replica.sqlite` and `replica-status.json`](#check-a-restored-replica-before-resuming) only when restoring a cleanly stopped replica with a saved status.

If the original stores and settings are intact, restart `publication`, check its identity and resume with `once`, not `init`. Otherwise stay stopped and reconcile both histories first. The replica checks an interrupted pin locally when it next processes that event. Check `retention.missing` for the number of confirmed gaps awaiting repair.

If the count is positive, use `retention.oldestMissing` even when `retention.oldest` is waiting for storage. If an older snapshot lacks `oldestMissing`, read a new one from the updated writer. Compare `missing` with `reason`. For example, `pin_missing` followed by `pin_uncertain` means the pin was absent and the latest check was inconclusive.

`retention.oldestMissing.block` and `logIndex` locate a candidate Ledger event. A later lookup at the same position can return a different valid message. Use a trusted copy of the original event or a trusted record of its CID. If histories disagree or you cannot confirm the CID, stop before restoring anything.

Check for that CID offline first. A missing pin alone does not mean the block is gone. If needed, restore a provider or the exact bytes verified against that CID and let the replica retry.

### Check a restored replica before resuming

Stop the replica and all other writers to the hosted repository, then stop `publication`. Back up its repository and the entire replica directory together. Preserve ownership and private modes (directory `0700`, files `0600`). Keep a separate, protected record of the last clean stop. Include the peer ID, both backup identifiers, the direct and recursive pin lists and the checksums below.

For a cleanly stopped replica with a saved status, use the read-only status command above with `--entrypoint=sha256sum` instead of `--entrypoint=node`. Replace everything after the image name with `/home/node/replica/replica.sqlite /home/node/replica/replica-status.json`. Require exit zero and two matching checksums on the restored copy. Status alone reads only the second file.

On an isolated copy of the hosted repository, compare the peer ID and complete pin list with the same record. Verify the pinned bytes offline. A matching peer can lack a recent pin even at the same scan position. If anything differs or you cannot rule out later work, keep both stores stopped. Preserve the originals and reconcile their histories. Checksums from the backup alone cannot establish that it is current. Do not run `init` or `once` to test a restore.

### Replace the hosted container on its original volume

Stop the replica before replacing `publication`. Keep the stopped repository and journal backups. After maintenance, use `docker compose ps -q publication` in the original inbox project. Require one healthy container on the original volume. Compare `docker compose exec -T publication ipfs id -f='<id>'` with the approved `localPeerId`. Stop on any mismatch. Recreate the replica with the **new container ID** and original settings and state. Require a later running snapshot, a current heartbeat and the expected reservations. Check `peers.connected` separately from `peers.peered`.

## Address routing and upgrades

The [peer sender](send.md) signs the lowercase recipient address as the v1 job’s `target`. The URL tells it where to deliver that job. A `target` left in an older registry cannot override the address.

Upgrade the receiving inbox and worker together **before** using the new sender. In Ledger mode, the inbox checks its configured node address and the worker checks its own signer. Keep their existing local queue name. An IPFS-only installation has no Ledger signer and accepts only an exact local target match. See [receiver settings](receive.md) before enrolling one.

Keep the matching registry snapshot for older tools. An older named inbox can reject a new address job. Use the saved file rather than signing a second submission. After rollback, older `status` and `retry` commands reject this release’s v2 files with `invalid_saved_job`. Keep this release available to run those commands on v2 files.

Before upgrading or rolling back, let an active Mycelium check finish. Look for `$OYA_LOCAL_DIR/mycelium/reports/YYYY-MM-DD.json` for the check’s UTC day. The worker exports it after freezing the results.

- Upgrading earlier can mark pending checks pinned to an old queue name `not_authorized`, even when the signal was sent and only the status lookup remains.
- Rolling back before results freeze can block later checks. The older worker needs a queue name to resume the unfinished plan and logs `mycelium_interrupted` without it. Run this release again to finish the day and export the report.

## Load the bundled list

From the repository root or the root of an extracted deployment bundle, with Node.js 24:

```sh
node node/production/scripts/peer-directory.mjs
```

This loads the included list by default and prints JSON. To read another copy:

```sh
node node/production/scripts/peer-directory.mjs list ./testnet-directory.json
```

Release bundles include the registry, this guide and the helper. The helper needs no dependency installation. The bundled registry is a snapshot and may differ from the latest list on main.

## Identify Mycelium senders

For full participation in the public testnet, **we recommend adding designated Mycelium addresses to `allowedSigners`**. Their daily signals test whether your node can receive and publish a signed message. Receiving signals is optional and does not make your node a Mycelium sender.

Check that the sender’s bundled registry lists your node address and current inbox URL. Listing your node tells senders where to reach it, not whose messages it accepts.

From the repository or extracted bundle root, list the addresses marked `"mycelium": true` in your release:

```sh
node node/production/scripts/peer-directory.mjs mycelium
```

Review each address before granting access. **An approved sender can submit any valid signed publication job, not just one daily signal.** In Ledger mode, your node pays the gas for those transactions.

Append the addresses you approve to `allowedSigners` in both the [inbox’s `inbox.json`](../host-inbox.md) and the [worker’s `node.json`](../run-locally.md). Keep your existing signers. For a running installation, recreate both services during a maintenance window. Review the list after upgrades because registry changes do not update explicit grants.

## Run the local Mycelium day check on a designated worker

Use the **existing inbox worker** from [Run locally](../run-locally.md), with the matching image and extracted bundle. `mycelium` above must list the worker's node signer. An empty list means this release has no designated sender. The worker checks the official registry **in its image**, not `worker.peers.registryFile`. Its inbox origin must match the URL listed for that signer. Use the deployed Sepolia Ledger and one worker per signer. Direct, IPFS-only and batch runtimes do not support this option.

While enabled, the worker attempts at most one ordinary signed signal per listed node per UTC day, including its own inbox. Obtain approval for the signals and the receivers' normal gas expenditure. To accept a sender, grant only that address on both inbox and worker. The overlay adds no grants. The check writes a **local report**, not a report transaction.

1. Source the installation's saved `compose.env`. Keep its project, image pin, platform, private files and existing overlays. On **first** setup only, create `$OYA_LOCAL_DIR/mycelium` with `mkdir -m 700`. This persistent journal must be owned by the non-root container UID. On restart, use the same directory.
2. In a private editor create `$OYA_LOCAL_DIR/mycelium-evidence.json` (worker-owned, mode 0600). For example, `{"rpcUrl":"https://rpc.example.invalid","ipfsUrl":"https://kubo-reader.example.invalid"}`. Replace both placeholders with trusted read endpoints: Sepolia JSON-RPC and a Kubo API that permits `POST /api/v0/cat`. Optional `rpcAuthorization` and `ipfsAuthorization` are separate read credentials; worker credentials are not copied. Use HTTPS or HTTP **loopback inside the worker's network namespace**. The worker's ordinary `http://ipfs:5001` writer URL is not an evidence reader. Do not expose Kubo's administration API to enable this check.
3. With the existing worker's Compose environment loaded, select the additional file and recreate **only `node`**, using its normal stop/start procedure. For a file-backed worker:

   ```sh
   export COMPOSE_FILE="$COMPOSE_FILE:$OYA_BUNDLE_DIR/node/production/docker/compose.mycelium.yaml"
   docker compose config --quiet
   docker compose up -d --no-deps --force-recreate node
   ```

   For a Keychain-backed worker use its documented helper for stop/start with the same selection. Retain the selected files for future starts. Do not launch a second Compose project. Configuration, signer and evidence files stay read-only in the container; only the journal bind is writable by the worker.

`GET /healthz` continues to describe the ordinary worker. The optional `mycelium` field is `running` while the day loop is active; `interrupted` means the check stopped but the worker can still process jobs. Use the Node 24 worker image or Node 24 for source-based journal recovery. Inspect `$OYA_LOCAL_DIR/mycelium/reports/YYYY-MM-DD.json` for the frozen UTC day's verified hashes and unconfirmed nodes. After an interruption, stop cleanly and resume with the same identity and complete journal. Recovery uses the original requests and one-hour cutoff. Do not resubmit, delete partial files, restore a stale backup, or start another observer against a different journal. If journal ownership or history is uncertain, leave the check disabled and reconcile first.

In the report’s `unconfirmed` list, `refused` means the receiver explicitly rejected the single jobs POST (HTTP 400, 403, 413 or 415). For example, check the receiver’s sender allowlist after a 403. No status request follows a refusal. `timeout` means the one-hour cutoff arrived without a final result. Check `lastStatus` for the last observation. An ambiguous reply is not proof of rejection and does not trigger another submission.

For a recognized interruption, `myceliumReason` in health and `reason` on the `mycelium_interrupted` log event identify the next check. An interruption without a reason is unclassified (including SQLite or filesystem errors); check storage access, disk space and whether another worker holds the journal before retrying.

| Reason | What to do with the worker stopped |
| --- | --- |
| `saved_job_mismatch` | Compare the signed job with the original request and receiver. Reinstate only the exact original bytes from verified evidence; if unavailable, leave the check disabled. Do not delete the file to skip the receiver. |
| `frozen_report_mismatch` | Preserve the conflicting report separately for investigation. After verifying the journal is authoritative, move the conflicting file aside and use the restore command below. |
| `clock_before_start` | Verify the host UTC clock against a trusted source. Resume when the clock is correct and has reached the recorded start; do not change the checkpoint time. |
| `checkpoint_damaged` | Preserve the complete journal and reconcile the affected day with its original jobs and receiver records. Do not hand-edit rows or restart from an older copy. |
| `identity_mismatch` | Verify the original sender, chain, contract and journal mount. Resume only with the matching configuration. |
| `journal_conflict` | Verify the mount and the day history across the database, claims and reports. Do not initialize a replacement database or recreate the day. |
| `journal_permissions` | Verify the mounted paths, file types, hard links, owner and private modes before restoring access for the worker. |

If the report was frozen but its file is missing from a **cleanly stopped, authoritative journal**, you can restore it even after the sender loses its designation. If the writer crashed, [inspect a copy](#inspect-a-copy-after-a-writer-crash) instead of running a writable restore on the original. From the existing worker environment, set `DAY` to the UTC date and `SENDER` to its public node address, then run:

```sh
docker run --rm --pull=never --network none --read-only --user "$OYA_CONTAINER_USER" \
  --mount "type=bind,src=$OYA_LOCAL_DIR/mycelium,dst=/journal" --entrypoint node "$OYA_NODE_IMAGE" \
  /app/src/mycelium/journal.mjs restore /journal "$DAY" "$SENDER"
```

This copies the exact frozen bytes from the matching journal to `reports/YYYY-MM-DD.json` without a key. A missing or unfinished day and a conflicting file are refused. If restore prints a `Reason`, use the matching row in the table above.

**Report publication is a supervised source integration.** The installed observer does not start a publisher. A compatible inbox can [coordinate report writes](../inbox-api.md#mycelium-report-writes) when explicitly enabled. The offline worker Kubo cannot read other publishers’ blocks. Use the configured read-only evidence service for those checks. Approval permits pinning the exact frozen report locally and on the public inbox peer over HTTPS **before** the gas check. A failed quote or lost race can leave that copy public without a Ledger entry and consume the approval. A failed quote leaves ordinary jobs available. Stop and reconcile a lost reservation reply even if you have no transaction hash.

Keep the original worker queue for publication and inspection. New day plans save it separately from the address used to sign peer jobs. Older plans use the queue in the local node’s roster entry. If neither is recorded, keep the local report. Do not edit the journal to assign a queue retroactively.

**If an unsigned day blocks later Ledger reports:** From the journal’s `reports/` directory, set `DAY` to the earlier UTC date and run `wc -c < "$DAY.json"`. The supervised publisher accepts at most 131,072 bytes, including the final newline. If that file is larger, the observer can still export later days locally, but the publisher cannot skip the unsigned day. Keep the original files and journal. Another approval will not make the report fit.

**Inspect the latest signed report after a lost reply.** Load the worker’s saved `compose.env` and stop only `node` (`docker compose stop node` for a file-backed worker, or the [Keychain helper’s `stop`](../deploy-with-agent.md#keychain-and-runtime-secrets-are-different)). Leave it stopped. The worker module is in the image, not the extracted bundle. Check that `OYA_NODE_IMAGE` matches the bundle’s `node/production/image.txt`. The pinned image must support `--check-mycelium-report` (node-v0.7.0 does not), and the inbox must support the authenticated `/v1/worker/report` lookup.

Set `SENDER` to the original signer’s **public address** and `DAY` to the frozen UTC date (`YYYY-MM-DD`). The inspector refuses a different day before checking its receipt. The worker project’s default network must reach the configured inbox and both trusted readers above. Set `READER_NETWORK` if the installation uses a different network. For a loopback reader, select its running network namespace (`container:NAME`); sharing a bridge does not share loopback. For Keychain, set `OYA_WORKER_SECRET_FILE` to an approved temporary worker-token JSON file (worker-owned, mode 0600) and remove it afterward. Do not start the worker to obtain its token.

```sh
check_report() {
  docker run --rm --pull=never --platform "$OYA_NODE_PLATFORM" --user "${OYA_CONTAINER_USER:?}" \
    --network "${READER_NETWORK:-${COMPOSE_PROJECT_NAME:?}_default}" \
    --read-only --cap-drop=ALL --security-opt=no-new-privileges \
    --mount "type=bind,src=$OYA_LOCAL_DIR/node.json,dst=/config/node.json,readonly" \
    --mount "type=bind,src=$OYA_LOCAL_DIR/worker.json,dst=/config/worker.json,readonly" \
    --mount "type=bind,src=${OYA_WORKER_SECRET_FILE:-$OYA_LOCAL_DIR/worker-secrets.json},dst=/run/secrets/worker.json,readonly" \
    --mount "type=bind,src=$OYA_LOCAL_DIR/mycelium-evidence.json,dst=/run/secrets/mycelium-evidence.json,readonly" \
    --mount "type=bind,src=${1:?Pass the journal directory},dst=/var/lib/oya/mycelium,readonly" \
    --entrypoint node "$OYA_NODE_IMAGE" /app/src/inbox/worker.mjs --check-mycelium-report \
    /config/node.json /config/worker.json /run/secrets/worker.json \
    /var/lib/oya/mycelium /run/secrets/mycelium-evidence.json "${SENDER:?Set the public node address}" "${DAY:?Set the frozen UTC day}"
}
check_report "$OYA_LOCAL_DIR/mycelium"
```

The inspector opens SQLite read-only. If a writer holds the journal or SQLite needs to roll back an interrupted write, it stops before the inbox lookup. Keep `days.sqlite` and its `days.sqlite-journal` together. Do not mount a signing key, `node.env`, database credentials or the whole installation.

Exit 0 verifies the exact frozen bytes (`contentBytes`), even if today’s fee cap is lower. After a lost completion reply, `inboxCompleted: true` means the inbox recorded completion. With `inboxCompleted: false`, publication verified but the open reservation still blocks ordinary leases for that queue.

`Cannot match the signed report checkpoints` does not tell you whether the journal holds a signed attempt. [Look up the report](../inbox-api.md#mycelium-report-writes) with the worker token and the exact UTC day. A null day hides the transaction.

- If the inbox returns a different day, set `DAY` to that date and run `check_report` again. The inspector checks only the latest signed report. Success verifies the returned day, not the earlier report. For the earlier report, use its saved Ledger position.
  - If you didn’t save it, [find Ledger records](../inbox-api.md#find-ledger-records-to-verify) in the blocks where publication could have landed, possibly days after the report date. [Verify each candidate](../inbox-api.md#verify-ledger-evidence) with the expected `nodeAddress` and the `contentSha256` of the original `reports/YYYY-MM-DD.json`, including its final newline. An empty search doesn’t rule out publication.
- If the day matches but `transaction: null`, the inbox has no saved transaction. A signature may still exist.
- If the checkpoints still do not match or the lookup returns `report: null`, keep the worker stopped until you can account for any signatures using independent signing history.

For any open reservation, keep the worker stopped and preserve both stores and independent signing history for maintainer review. There is no supervised recovery command to release the queue. Do not clear the row or sign again.

After successful verification, while this attempt is current, save just `transactionHash`, `logIndex` (the block-wide integer), `nodeAddress` and `cid` for an independent [Ledger reader](../inbox-api.md#verify-ledger-evidence) with its own settings.

If the inspector says the transaction *failed in the checked block*, it matched a failed receipt at the signed transaction’s block position (exit 1). Other errors, including a missing receipt or missing bytes, do not establish failure on chain. Inspection neither claims work nor clears a reservation. Keep the current limits and both stores; do not resend. After a restore, reconcile independent signing history before restarting a writer.

To disable, cleanly stop the worker, restore its original Compose selection and recreate only `node`, preserving the journal. The automated upgrader does not support an active writable-journal overlay; follow [the upgrade guide](../upgrade-node.md) with the ordinary worker configuration before opting in again.

### Inspect a copy after a writer crash

If you have the transaction hash and block-wide log index, use the [independent reader](../inbox-api.md#verify-ledger-evidence) first. It needs neither the journal nor the worker token. Supply the expected node address and CID when known. Without them, it checks what was published at that position, not whether you selected the intended report.

Without that position, you can check the latest signed report if you know its frozen UTC `DAY`. Confirm that **all writers are stopped and will stay stopped**, and that you have the complete original rollback-mode journal, including its matching `days.sqlite-journal`. A checkpoint error alone does not establish this. Leave mixed, missing or uncertain files untouched.

Run as the worker’s host user. In the same shell as `check_report`, change to a private local directory outside the installation with room for the whole journal. The offline restore writes only to a new copy. The checker mounts that copy read-only. It accepts only the latest signed day and requires that day to match the requested export.

```sh
(
  set -eu
  umask 077
  install=$(cd "${OYA_LOCAL_DIR:?}" && pwd -P)
  case "$(pwd -P)/" in "$install/"*) printf '%s\n' 'Choose a directory outside the installation.' >&2; exit 1 ;; esac
  src="$install/mycelium"
  test -f "$src/days.sqlite"
  test -f "$src/days.sqlite-journal"
  test ! -e "$src/days.sqlite-wal"
  test ! -e "$src/days.sqlite-shm"
  other=$(find "$src" ! \( -user "$(id -un)" \( -type d -perm 0700 -o -type f -perm 0600 -links 1 \) \) -print)
  if [ -n "$other" ]; then printf '%s\n' 'Stop: unexpected, non-private or linked journal entries.' >&2; exit 1; fi
  copy=$(mktemp -d "$(pwd -P)/mycelium-review.XXXXXXXX")
  cp -Rp "$src" "$copy/journal"
  docker run --rm --pull=never --platform "$OYA_NODE_PLATFORM" --network none --read-only \
    --user "${OYA_CONTAINER_USER:?}" --cap-drop=ALL --security-opt=no-new-privileges \
    --mount "type=bind,src=$copy/journal,dst=/journal" --entrypoint node "$OYA_NODE_IMAGE" \
    /app/src/mycelium/journal.mjs restore /journal "${DAY:?Set the frozen UTC day}" "${SENDER:?}"
  check_report "$copy/journal"
)
```

`reports/YYYY-MM-DD.json` confirms only that the day was frozen. The last step prints the verified publication only when its day matches `DAY`. Even a failed restore can change the copy. Keep it private: it contains signed jobs. Never replace the original with it, start a writer from it or treat it as permission to retry.

## Fetch the updated list

Once this feature is merged into upstream `main`, new or existing operators can retrieve the current list with:

```sh
node node/production/scripts/peer-directory.mjs fetch
```

`fetch` reads only the fixed official GitHub source, with a ten-second timeout, a 1 MiB response limit and no redirects. It prints the list only after a successful HTTP response and basic JSON/record checks. It does not contact listed nodes. Exit codes are 0 for success, 1 for loading failure and 2 for incorrect arguments.

To save a refreshed copy without losing an existing copy on a failed download, run this from the directory where you keep the public registry:

```sh
# Set this to your checkout or extracted bundle root.
OYA_SOURCE=/path/to/oya-source
(
  umask 077
  stage=$(mktemp -d ./testnet-directory.XXXXXX) || exit 1
  candidate="$stage/testnet-directory.json"
  trap 'rm -f "$candidate"; rmdir "$stage"' EXIT
  node "$OYA_SOURCE/node/production/scripts/peer-directory.mjs" fetch > "$candidate" &&
    mv -f "$candidate" .
)
```

The shell replaces `./testnet-directory.json` only after a successful fetch. If that name is a directory, the save fails and leaves it untouched. If it is a symlink, the move replaces the link itself. If the fetch fails, keep using your previous copy or retry later.

## Send to one chosen node

Use the [chosen-node sender](send.md) with `send RECIPIENT TEXT_FILE` to sign as the node selected by `OYA_LOCAL_DIR`, automatically select its configured or bundled registry, and save one ordinary job before submitting it. Retry/status reuse the saved destination without loading a key. The same functions are importable by automation.

## Routing is separate from authorization

Loading or fetching this address book does **not** change `allowedSigners`, node keys, configuration or running services. Operators may explicitly enable [peer publication reception](receive.md) using an installed snapshot on both inbox and worker. That opt-in adds all members to effective publication authorization while preserving explicit local grants. The guide also covers offline preparation and explicit one-shot submit/status commands.
