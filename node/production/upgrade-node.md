# Upgrade an existing inbox and worker

Moving from a home-only store to hosted publication? Use the [hosted migration procedure](#migrate-to-hosted-publication) on both hosts. Finish that move in the original mode before any Sepolia switch.

Use `scripts/upgrade-node.py` to select a **published, stable node release**, inspect the proposed change, and replace the application image. It preserves configuration, execution mode, target, keys, Compose project, Docker context, private mounts and named volumes. For an upgrade that also switches an IPFS-only node to Sepolia, give your agent [one instruction for both hosts](deploy-with-agent.md#upgrade-and-switch-to-sepolia).

The helper is for the released Compose **worker + Kubo** and **inbox + bundled PostgreSQL**, optionally with the HTTPS proxy. It requires Python 3.9+, Docker Compose 2.30+ with `--no-env-resolution` listed in `docker compose config --help` (check both hosts before downtime), a local Linux Docker engine or Docker Desktop, and access to GitHub/GHCR. Run it on each role's own host. It does not administer SSH hosts, managed databases, direct HTTP nodes, scaled workers, or schema/storage migrations. Custom application argument paths are rejected so the configuration and database being checked are the ones the runtime uses. Unsupported topology or changed dependency settings stop before application replacement; use a reviewed manual migration for those cases.

Use this guide and the helpers from a trusted checkout or the verified bundle for the release you plan to install. Run the commands from the directory containing `node/production/`.

For a designated Mycelium sender, upgrade the hosted inbox first. Check the [reader selection](peers/README.md#verify-the-mycelium-reader) before worker startup. A bare unauthenticated HTTP loopback reader switches to hosted reads automatically. To preserve that specific reader, set `"useHostedIpfs": false` in the private evidence file before restarting. Preserve the journal. After startup, verify a known remote CID through the worker and inspect the next daily report.

## Migrate to hosted publication

Use this procedure **instead of ordinary apply** when moving the 0.7.0 worker and bundled PostgreSQL inbox to the first bundle with `publication`. The inbox will serve public content from a new Kubo identity. The worker keeps its original store offline. Confirm the operator approves serving historical content from the hosted network. Keep signing keys on the worker. Arrange a maintenance window, stop other operators and automation from changing the installation and record each completed step privately. Stop on any unexpected result.

### Stage both roles

Use Bash in a trusted checkout or verified target bundle. Use an explicit stable `TARGET_RELEASE` on both hosts. Set `ENV_FILE` to the absolute path of that role's private `compose.env` and `ROLE` to `worker` or `inbox`. Use the recorded local Docker context. Include [Keychain references](#keychain-managed-workers) for a managed worker. Unset exported download overrides as in [release selection](#1-review-the-release-and-preview-both-hosts).

```sh
python3 -B node/production/scripts/upgrade-node.py stage-migration \
  --role "${ROLE:?}" --env-file "${ENV_FILE:?}" --release "${TARGET_RELEASE:?}"
```

Record the printed directory as `ATTEMPT` on each host. Keep it permanently: it contains the verified release and private selections. Staging verifies the current installation, checks existing mounts and writes `previous.env` and `candidate.env`. It does not install either file or change a running container. Ordinary `apply` still refuses topology changes.

Compare both files privately. Only the bundle, image digest and bundle paths in `COMPOSE_FILE` should change. For Keychain workers, leave the temporary worker overlay out of the saved selection. Use the Keychain helper to start the worker. In separate clean shells, source each trusted file and inspect `docker compose config` privately. Check context, project, image, public binds, proxy policy, identities, targets, mode, volumes, backup capacity and available ports. Confirm the same release and image on both hosts. The inbox adds `publication-data` and public TCP/UDP 4001. Require a **new, unused** project volume, private API and gateway, and a separate network from home. The worker removes swarm ports. Stop for unrelated differences, custom topology, a preexisting destination volume or schema changes beyond the startup migration below. Pull the approved pinned images with `docker compose pull` under the candidate settings before the outage.

For an existing Mycelium sender, keep the official `docker/compose.mycelium.yaml` in the saved `COMPOSE_FILE` for staging and quiesce. Verify both renders use the same writable `$OYA_LOCAL_DIR/mycelium` journal and read-only evidence file. Ordinary preview and apply do not support this overlay.

### Prepare the intake gate

**Before entering maintenance, let each active Mycelium check finish.** Keep intake open and the old worker running until it exports the frozen report for the check’s UTC day. Confirm that `$OYA_LOCAL_DIR/mycelium/reports/YYYY-MM-DD.json` exists for that day before blocking intake or stopping the worker. A sent signal is not enough. If only the status lookup remains, the new worker can still mark a check tied to the old queue name `not_authorized`.

For the bundled HTTPS proxy, make a private copy of the candidate `node/production/inbox/Caddyfile` at `$ATTEMPT/Caddyfile`. Remove `/v1/jobs` from the `@api` line and insert this inside the site block before `@report`:

```caddyfile
    handle /v1/jobs {
        respond "Maintenance" 503
    }
```

Save this temporary override as `$ATTEMPT/maintenance.yaml` (keep both files readable by the proxy operator):

```yaml
services:
  proxy:
    volumes:
      - type: bind
        source: ${ATTEMPT:?}/Caddyfile
        target: /etc/caddy/Caddyfile
        read_only: true
        bind: {create_host_path: false}
```

After loading the selected inbox settings in each shell, define:

```sh
maintenance() (
  export ATTEMPT
  export COMPOSE_FILE="${COMPOSE_FILE:?}:${ATTEMPT:?}/maintenance.yaml"
  docker compose "$@"
)
```

Check `maintenance config` privately under both selections. Only the Caddyfile source should change relative to each normal render. Keep this override out of the saved selectors. Block direct and alternate intake paths too. Without the bundled proxy, require an equivalent gate on every ingress before continuing.

### Freeze and inventory

1. With the old settings run `maintenance up -d --no-deps --force-recreate --wait proxy` if bundled. From outside, require HTTP 503 for an unsigned empty POST to `/v1/jobs` and the expected status for a saved request at `/v1/status`. Stop if either fails.
2. Follow [recovery and worker shutdown](#2-prepare-recovery-and-stop-every-worker) using the old selection. Keep workers stopped. Back up each stopped sender’s complete journal and evidence settings privately. Never substitute an empty or stale journal. Under the original inbox settings stop the proxy (if used) and inbox, leaving PostgreSQL running. Verify clean exits. [Back up and test the database](host-inbox.md#back-up-the-bundled-database). Record queue state, CIDs, in-flight signed checkpoints and transaction hashes. Never reset a nonce, replay a job or sign a replacement to copy data.
3. **Rehearse before cutover.** Restore the frozen dump into a separate isolated project with fresh volumes, no external access, proxy or workers, and a database URL pointing only at the copy. Start the candidate inbox with its required dependencies there using the same database role and PostgreSQL version. Startup applies the schema even with reports disabled. Require healthy startup, unchanged job history and checkpoints, and verify `oya_mycelium_reports`, `oya_inbox_targets.claim_revision` and the `oya_fence_report_writer` trigger on `oya_inbox_jobs` in psql with `\d` on each table. The inbox role needs table ownership and function and trigger creation rights. Stop on any discrepancy. Repeat these checks on the live database after inbox startup. Changing images will not undo this migration.
4. On the worker, record the full `ipfs` container ID and compare `docker compose exec -T ipfs ipfs id -f='<id>'` with the installation record. Save this as `HOME_PEER`. Reconcile `docker compose exec -T ipfs ipfs --offline pin ls --type=recursive -q` with the job archive, Ledger history, interrupted jobs, IPFS-only results, pruned history and Mycelium reports. A pin list may include unrelated private content and may omit lost blocks. Resolve every gap before cutover.
5. Set `STAGE` to a new absolute path outside the installation. Create it with `mkdir -m 700 "$STAGE"`. Write `approved.txt` inside it, mode 0600, one approved raw SHA-256 CID per line without duplicates. Use LF line endings and at most 250,000 entries per private transfer directory. Include only public Oya blocks up to 131072 bytes each. Record the count and the first field of `shasum -a 256 "$STAGE/approved.txt"` independently as `APPROVED_SHA`. The helper checks this inventory, not its completeness. If a reconciled inventory is genuinely empty, document that decision and skip the transfer commands only. An empty file is an error.

Under the original worker settings, from the target bundle root:

```sh
python3 -B node/production/scripts/migrate-publications.py export \
  --stage "${STAGE:?}" --sha256 "${APPROVED_SHA:?}" --home-peer "${HOME_PEER:?}" \
  --container "$(docker compose ps -q ipfs)"
```

Require the approved count. Copy only this directory over an authenticated private channel to a new private directory on the inbox host. Preserve modes and verify ownership there. Keep the independent checksum and home peer record separate from that copy. Keep the original Kubo available until hosted verification succeeds.

### Verify the hosted store before switching

On the inbox host source the reviewed `candidate.env` in a clean shell. Run `docker compose up -d --no-deps --wait publication`. Inspect the attached volume and record the new identity from `docker compose exec -T publication ipfs id -f='<id>'` as `HOSTED_PEER`. Confirm it differs from `HOME_PEER`. Set `STAGE` to the transferred directory. From the target bundle root define:

```sh
transfer() {
  python3 -B node/production/scripts/migrate-publications.py "$1" \
    --stage "${STAGE:?}" --sha256 "${APPROVED_SHA:?}" \
    --home-peer "${HOME_PEER:?}" --hosted-peer "${HOSTED_PEER:?}" \
    --container "$(docker compose ps -q publication)"
}
transfer check
```

Require exit 0 and the expected count. `check` reads the full batch without writing pins. **After approval** run `transfer import`. This may advertise the approved blocks publicly. Then run `transfer verify`. Both require recursive pins and matching offline block reads for every CID. Stop on any discrepancy. Check [retrieval from another network](host-inbox.md#check-a-hosted-copy-source-builds). Preserve the export and back up the stopped hosted volume separately. Restart the same `publication` service and repeat verification.

### Switch the inbox first, then the worker

On each host use its own `ATTEMPT` and `ENV_FILE`. Confirm the recorded context and that no operator has changed configuration since staging. Install the reviewed selection **only at that role's turn**. This function first checks the old file and uses a same-directory rename:

```sh
select_candidate() (
  set -eu
  cmp -s "${ENV_FILE:?}" "${ATTEMPT:?}/previous.env"
  staged=$(mktemp "${ENV_FILE}.migration.XXXXXXXX")
  cp "$ATTEMPT/candidate.env" "$staged"
  chmod 600 "$staged"
  cmp -s "$ATTEMPT/candidate.env" "$staged"
  mv "$staged" "$ENV_FILE"
)
```

1. **Inbox:** run `select_candidate` and load the saved `compose.env` in a fresh shell. Confirm the original PostgreSQL volume and healthy database. Run `docker compose up -d --no-deps --force-recreate --wait inbox`, verify the schema and local health, then run `maintenance up -d --no-deps --force-recreate --wait proxy` if bundled. Repeat the external 503 and status checks before starting a worker.
2. **Worker:** under the old settings stop only `ipfs`. Back up the stopped home volume and test restoration in isolation before the Kubo version change. Keep the original backup. Run `select_candidate`, reload the saved file in a fresh shell, then `docker compose up -d --no-deps --force-recreate --wait ipfs`. Confirm the original volume, unchanged peer ID, offline command and no published swarm ports. Recheck the hosted copies with home offline.
3. **Reopen intake before starting a Mycelium sender.** For workers without automatic signals, defer this step until after worker acceptance. After accepting the inbox and storage checks and getting approval for new jobs, run plain `docker compose up -d --no-deps --force-recreate --wait proxy` or remove the equivalent gate. From the worker’s network, check that the unsigned empty POST now gets the expected inbox validation error instead of 503. A sender’s daily check can run immediately. A self-signal sent during maintenance gets a 503 and the sender checks status rather than submitting twice. If reopening fails, keep the sender stopped.
4. **Resume:** confirm approval for queued broadcasts and any automatic signals. Start one worker with its [Keychain lifecycle](#keychain-managed-workers) or, for file-backed credentials, `docker compose up -d --no-deps --force-recreate --wait node`. Check polling and reconcile retained jobs and transaction hashes. For senders, verify `mycelium: running`. Follow the [end-to-end checks](#4-upgrade-and-resume-the-worker) within authorized scope and record both release selections. Keep the old backups through acceptance.

### Interrupted migration

Keep workers stopped. Keep the intake gate in place on any proxy restart. Compare saved selectors with both recorded files and inspect actual container images, mounts and checkpoints. Recheck identities. Repeating export checks existing files. If interrupted during file creation, preserve the partial directory and export into a fresh one. Retry `check`, `import` and `verify` on the **same** hosted store. Reimporting pins the same bytes. Investigate unexpected files, changed inventory or different identities before proceeding.

Before any worker resumes, return to the prior selection only after checking compatibility, reconciling the queue and stopping changed services. Use the same guarded rename with the two filenames reversed on switched hosts. Preserve both stores. Never start older Kubo against a migrated volume: use a verified compatible recovery copy. After any possible broadcast or new write, keep the latest database and follow [recovery records](#recovery-records-and-failures) before deciding how to proceed. A rollback cannot withdraw public content.

## Switch from IPFS-only to Sepolia

An explicit request to upgrade and switch authorizes the agent to perform both operations in one maintenance window. Do not ask for another mode confirmation. The agent runs the release helper on each host, then changes the target using the same installation. For an ordinary upgrade, skip this section.

1. **Check the new settings before downtime.** Identify both hosts and confirm the approved RPC, dedicated funded node signer and gas limits. Every permitted sender can spend the node's gas. Check explicit grants and any `peers` registry on both hosts against the operator's instructions. Ask only for missing inputs or authority.
2. **Choose the new target.** PostgreSQL binds the old name to IPFS. Pick an unused name such as `my-node-sepolia` and record it for retries. If the request includes [Mycelium](peers/README.md#run-the-local-mycelium-day-check-on-a-designated-worker), check the selected image's sender designation, inbox URL and new target before scheduling downtime.
3. **Upgrade the current installation.** Run the [verified release procedure](#1-review-the-release-and-preview-both-hosts) through [worker restart](#4-upgrade-and-resume-the-worker) with the original IPFS settings on both hosts. Verify retained jobs and content. Reserve any authorized new delivery test for Sepolia.
4. **Drain the current target.** Verify [queue inspection](inbox-api.md#inspect-the-queue-without-claiming-work) before pausing submissions. Pause new requests to `/v1/jobs` while allowing worker and status requests. Keep the IPFS worker running until queued and processing counts reach zero. Reconcile outstanding checkpoints, stop every worker, then recheck the queue. The [switch helper](#check-and-switch-both-hosts) stops the inbox and backs up the settings and database during apply. Keep the original target, jobs and signed requests intact.
5. **Configure both hosts.** Set the new target in [`inbox.json`](host-inbox.md#prepare-the-host) and [`worker.json`](run-locally.md#3-host-and-connect-the-inbox). Set inbox execution to `ledger` with the [deployed Sepolia chain and Ledger](README.md#deployed-sepolia-ledger) and the signer's public address. Configure [local Ledger settings](run-locally.md#2-configure-one-execution-mode) in `node.json` and the protected local signer in `node.env`. Match the approved senders on both hosts. Keep the existing projects, volumes and worker credential.
6. **Resume one worker.** Validate both Compose configurations. Recreate only the inbox application and verify its target, database health and HTTPS. Then recreate the local worker using its existing [Keychain lifecycle](#keychain-managed-workers) when applicable. Verify recent successful polls and the expected target, mode, chain, contract and node address at the worker's private `/healthz`. Restore submissions within the authorized logging scope. Update local clients and the private handoff record. Report the new target for external senders and any public registry update.
7. **Verify delivery within scope.** For an authorized test, sign one fresh request for the new target. Check `logged`, the matching Ledger receipt and event, and the exact signed bytes retrieved from IPFS. Reuse its saved envelope for status checks. If testing is outside scope, report delivery as unverified. Never replay old jobs under the new target.

If interrupted, keep submissions paused and stop the worker before reconciling the actual settings, both queues and any transactions. Resume with the recorded target. Follow [recovery guidance](#recovery-records-and-failures) before any rollback.

### Check and switch both hosts

Use `scripts/switch-to-sepolia.py` for an existing worker and HTTPS inbox with bundled PostgreSQL, explicit signer lists and the deployed Sepolia Ledger. Install the same verified image on each host first. Keep the trusted Compose files and candidate settings outside the checkout. Review worker overrides, mounts, RPC, signer and Mycelium recipients before use. Starting a designated worker with the daily option can send immediately.

Prepare private candidate directories (0700) with files readable only by the owner (0600). Each needs a proposed `compose.env` pointing to the existing installation. Add the proposed `worker.json` and `node.json` locally and `inbox.json` remotely. For a new Mycelium setup, prepare the [journal and evidence settings](peers/README.md#run-the-local-mycelium-day-check-on-a-designated-worker) and put the proposed `mycelium-evidence.json` in the worker candidate directory.

Use matching copies of `upgrade-node.py` and `switch-to-sepolia.py` from the same trusted checkout or bundle on both hosts. The SSH wrapper must verify the host key, accept a single remote command and pass through its output and exit status. Use absolute paths or paths relative to the remote login directory for the three inbox arguments. The remote host needs `sha256sum`. Set the following variables from the private installation record and approved gas limits.

```sh
python3 -B node/production/scripts/switch-to-sepolia.py preview --role both \
  --directory "$WORKER_DIR" --candidate "$WORKER_CANDIDATE" \
  --ssh-wrapper "$SSH_WRAPPER" --inbox-scripts "$INBOX_SCRIPTS" \
  --inbox-directory "$INBOX_DIR" --inbox-candidate "$INBOX_CANDIDATE" \
  --node-address "$NODE_ADDRESS" --max-gas "$MAX_GAS" --max-fee-per-gas-wei "$MAX_FEE_WEI"
```

Include `--grant-self` only when adding the node signer to the authorized senders. Preview checks both hosts for unresolved recovery attempts. It also checks the stopped local worker, remote helper checksums, old queue, unused target, matching targets, image digest, grants, gas ceilings and HTTPS access controls. For inbox-only inspection before worker shutdown, run `preview --role inbox` on the inbox host with its own `--directory`, `--candidate`, `--node-address` and applicable grant flag.

After confirming every worker is stopped, repeat the two-host command with `apply` in place of `preview` and append `--workers-stopped`. Apply repeats the checks, locks the worker installation and backs up its settings before changing the inbox. It stops the inbox, rechecks the queue, saves the inbox settings and a PostgreSQL dump, then recreates the inbox. It verifies retained history, private health and public HTTPS before installing worker settings. Keep both candidate directories and all recovery records. If interrupted, check `.oya-upgrades/active.json` on both hosts and reconcile the recorded attempts before resuming. Use the existing credential manager to start one worker.

Run the same command with `status` and `--previous-target "$OLD_TARGET"` after startup. Status needs only the installation directories, SSH wrapper, remote script directory and node address. It checks live health, identity and HTTPS and reports aggregate job counts. Verify delivery separately using the saved job. When the approved test is the daily self-signal, use that signal for the delivery check.

## 1. Review the release and preview both hosts

Select the current stable release once. Run this in one shell and record the printed tag with your private installation notes.

```sh
TARGET_RELEASE="$(curl -fsSL https://github.com/oyaprotocol/oya-commitments/releases/latest/download/release.txt | sed -n 's/^Git tag: //p')"
printf '%s\n' "${TARGET_RELEASE:?Could not resolve a release tag}"
```

Review that tag's release notes for migration and recovery requirements. In each other shell set `TARGET_RELEASE` to the same recorded tag. Keep it fixed through both previews and both applies, even if a newer release appears. The helper verifies the exact tag, commit, archive and image. Complete any required schema or storage migration separately.

Preview and apply use `--release` to select the target. If you exported `OYA_NODE_RELEASE` only to download the bundle, run `unset OYA_NODE_RELEASE` before preview. If a custom Compose file uses it, save its literal value in the role's private `compose.env` instead.

Use the **existing** private `compose.env` for each role. Its saved selectors must include absolute bundle/private paths, the immutable image, project name, and Compose files, plus any custom interpolation overrides. Use literal exported values as produced by the setup guides' `printf %q` commands. The helper parses these settings without executing shell code; general shell commands and substitutions are rejected. Put Docker on your invoking shell's `PATH` if necessary. Finish configuration edits before starting maintenance. The helper fingerprints the exact `compose.env` bytes it parsed and rejects edits detected during preflight rather than overwriting them; later configuration drift is rechecked before stopping services and before saving selectors.

If `compose.env` omits a custom port, use `docker compose ps` in the running project to check the host mapping. Save the port as a literal export: `OYA_INBOX_PORT` for inbox health, `OYA_HTTP_PORT` for worker health, or `OYA_IPFS_PORT` for Kubo peers.

Worker host:

```sh
python3 node/production/scripts/upgrade-node.py preview \
  --role worker --env-file "$HOME/oya-private/local-inbox-node/compose.env" \
  --release "$TARGET_RELEASE"
```

Inbox host:

```sh
python3 node/production/scripts/upgrade-node.py preview \
  --role inbox --env-file "$HOME/oya-private/inbox/compose.env" \
  --release "$TARGET_RELEASE"
```

Preview fetches the selected release metadata and three public assets into an automatically cleaned temporary directory. It checks GitHub asset SHA-256 digests, the archive checksum and manifest in the release notes, the selected Git tag's resolved commit against the manifest revision (including annotated tags), matching archive/image identities, safe archive paths and file types, and the image's source/revision/version labels directly from GHCR. It compares the rendered old/new Compose configuration with the actual local containers and storage. The image must have a manifest for the selected platform; retain your existing amd64 override on ARM hosts.

Preview **does not pull an image, stop/start services, change saved settings, read Keychain, or create installation recovery records**. It is not offline: GitHub/GHCR and Docker inspection must be available. The normal command requires an explicit action; there is no implicit apply or `latest` selection.

## 2. Prepare recovery and stop every worker

Back up configuration, sender/node keys and IPFS storage using your established protected backup procedure. The application update preserves Kubo and its volume; it does not create an IPFS snapshot or an off-device backup. A consistent Kubo copy requires stopping its sole owning daemon first. Keep its peer identity private and never run a restored copy concurrently with the original. Test recovery on isolated storage, not by overwriting the live volume.

On **every worker host** connected to the inbox:

```sh
python3 node/production/scripts/upgrade-node.py quiesce \
  --role worker --env-file "$HOME/oya-private/local-inbox-node/compose.env"
```

Quiesce stops the selected worker and verifies shutdown. It leaves Kubo and its volume available. It rejects a forced/failed shutdown rather than assuming in-flight work finished. Save the reported recovery directory. Confirm that no other machine, service manager or operator can restart a worker during maintenance. Local container inspection cannot prove remote workers are stopped.

The queue retains work while workers are offline, subject to deadlines and capacity. Saved CID and signed-transaction checkpoints remain authoritative. An unresolved Ledger transaction must resume from its original checkpoint; do not delete its row, reset its nonce, replace its fees, or create another request ID to make an upgrade pass.

### Keychain-managed workers

For a worker already managed by `keychain-worker.py`, append both existing references to **preview, stage-migration, quiesce and apply**:

```sh
--keychain-account oya-deploy --keychain-service oya-deploy-worker
```

If the helper also manages the Ledger node key, add its item name too:

```sh
--keychain-node-key-service oya-deploy-node-key
```

These are item names, not credential values. Detection of a helper-managed/missing token mount requires the explicit references. Quiesce and apply use the existing helper's stop/start lifecycle, retain `restart: "no"`, and remove temporary token files after startup or cleanup. Startup may request macOS approval; the upgrader does not weaken access controls or move the token into a persistent plaintext file. Never substitute ordinary `docker compose up` for Keychain startup. Changing credential modes is a separate operation. A file-backed worker may also use `restart: "no"`; disabling restart alone does not select Keychain mode or require Keychain references.

## 3. Upgrade the inbox first

After **all** workers have stopped, run on the inbox host:

```sh
python3 node/production/scripts/upgrade-node.py apply \
  --role inbox --env-file "$HOME/oya-private/inbox/compose.env" \
  --release "$TARGET_RELEASE" --workers-stopped
```

`--workers-stopped` is your explicit acknowledgement, not a claim that the command found remote workers. Apply acquires a per-installation lock, retains verified release assets, and saves private configuration copies and old/new selections. It pulls only the verified Oya image and rechecks its immutable identity and labels. Then it stops the inbox, takes a consistent PostgreSQL custom-format dump, and checks that `pg_restore --list` can read it. This catalog check is **not** a full restore test.

The helper atomically updates only the saved bundle/image/Compose selectors, recreates **only `inbox`** with `--no-deps`, and checks its image and container health. PostgreSQL and proxy containers and volumes are retained. Other settings and private files must remain unchanged. Keep the retained old bundle because an unchanged proxy may still mount its public Caddyfile.

Before proceeding, verify existing job status and execution identity, private inbox health, and public HTTPS with normal certificate validation. On the inbox host, load the same private `compose.env` used for the upgrade (adjust the path if needed):

```sh
source "$HOME/oya-private/inbox/compose.env" &&
  curl -fsS "http://127.0.0.1:${OYA_INBOX_PORT:-8788}/healthz"
```

The public `/healthz` route deliberately returns 404; use the inbox API and an existing signed job for external checks. Stop if records/checkpoints differ unexpectedly. Do not resume workers until the inbox is verified at the selected release.

## 4. Upgrade and resume the worker

On each worker host, after checking its counterpart inbox:

```sh
python3 node/production/scripts/upgrade-node.py apply \
  --role worker --env-file "$HOME/oya-private/local-inbox-node/compose.env" \
  --release "$TARGET_RELEASE" --inbox-ready "$TARGET_RELEASE"
```

Add the two Keychain references when applicable. `--inbox-ready` acknowledges that you verified the matching inbox release and existing state; it is not remote version discovery. The helper recreates only `node`, retaining Kubo, its volume and all execution settings. Worker health requires a recent successful inbox poll. The helper does not submit messages or broadcast test transactions.

Check retained job results and IPFS content, then perform a harmless end-to-end test within your established publication/broadcast scope. Save one signed request and reuse it for status and duplicate checks; do not prepare another ID to retry an uncertain result. IPFS-only completion is `published`; Ledger completion is `logged` with a verified receipt/event. A local pin does not prove independent replication.

In later shells, source the **updated** saved `compose.env` before using your existing monitoring commands. An already-open shell retains its old environment until you source it again. `docker compose start` alone does not upgrade an image.

## Recovery records and failures

Each mutating operation records an attempt under the private installation's `.oya-upgrades/` directory. Apply records include the selected release/source/image, phase, original and new selectors, configuration fingerprints and protected copies of mounted settings, Keychain references when used, and inbox backup/checksum when completed. The recovery root is synced through its parent before services stop; backup files, release assets and their directory entries are synced before the saved selectors are committed. Quiesce records its project/context, configuration fingerprints, credential references and shutdown phase; it does not make release/configuration/database backups. They can contain credentials and broadcastable signed transaction data: retain owner-only access and protect any off-device copies.

The active bundle is retained inside its attempt directory. **Do not delete successful attempt directories or old bundles just because an upgrade completed.** Inspect the current saved selectors and actual mounts before any deliberate retention cleanup. The helper performs no automatic pruning.

Failures return nonzero. Journaled attempts retain `failed_stage` plus a sanitized `error_category` rather than child output. Once mutation begins, the helper tries to stop the affected application and records whether shutdown was confirmed; it does not automatically start an old image or restore PostgreSQL. If Docker is unavailable, shutdown may be unconfirmed: inspect and stop affected workers manually. A failure after saving selectors may leave them pointing at the new image while its service is stopped. Inspect the journal and actual containers rather than blindly sourcing an older file and restarting.

An unresolved `.oya-upgrades/active.json` blocks another mutating attempt. After inspecting the retained attempt, reconciling transaction/checkpoint state and confirming stopped services, the operator can archive the marker and deliberately retry; retain the entire attempt directory. Read-only previews remain available. A successful quiesce clears its active marker but keeps its journal.

Never use an older database dump as an ordinary image rollback. A transaction may have been broadcast after that dump, so restoring it can lose replay protection even if an old image starts successfully. A different image cannot reverse a schema migration. Retain the latest database, keys, queue records and IPFS state; decide any rollback from the release's compatibility rules and observed transaction state. The helper deliberately has no automatic rollback or row-deletion command.
