# Run a live node locally

Check an existing node with [key-free host status](operator-status.md), using a private profile and Node.js 24+.

For full participation in the public testnet, we recommend adding [designated Mycelium senders](peers/README.md#identify-mycelium-senders) to `allowedSigners` in `node.json` and the inbox’s `inbox.json`. In Ledger mode, your node pays gas for their jobs. [Registry-wide reception](peers/receive.md) grants publication rights to every listed address.

Run Oya and Kubo on your own computer, mini PC, or other local device. Agents send signed messages to an HTTPS inbox backed by PostgreSQL. Your node polls using outbound requests, so it needs no public IP address, router forwarding, tunnel, or inbound message endpoint. The inbox and PostgreSQL can be hosted wherever you choose, together or separately.

For agent-managed setup, secure credential handoff, and optional macOS Keychain-backed worker startup, see [Deploy with an agent](deploy-with-agent.md). The commands below use persistent protected runtime files; the Keychain helper replaces the worker token's storage and startup lifecycle.

Messages remain queued while the local device is asleep or offline. `202` means the inbox saved the job; check its status for publication. New nodes default to verifying signed messages, publishing to IPFS, then logging CIDs to the [deployed Sepolia Ledger](README.md#deployed-sepolia-ledger). This guide uses the published [current image and deployment bundle](https://github.com/oyaprotocol/oya-commitments/releases/latest), which include the Sepolia defaults and templates and support both modes below. For local-only clients, see the [direct HTTP guide](run-direct.md).

| Mode | Completed job | Local requirements |
| --- | --- | --- |
| Default Ledger (`ledger`) | `logged`, with CID and transaction hash | Kubo, approved Sepolia RPC, separate dedicated node key funded with Sepolia ETH; Ledger is already deployed |
| Explicit IPFS-only (`ipfs`) | `published`, with CID | Kubo; no Ethereum RPC, node transaction key, or gas |

Both modes verify signatures and enforce allowlists at the inbox and again locally. Full mode uses an RPC provider; it does not synchronize an Ethereum full node. The inbox stores message content, signatures, progress, and prepared Ledger transaction bytes, but never needs the node private key. A local IPFS pin may be unavailable while the only device holding it is offline; arrange replication separately if continuous retrieval matters.

## 1. Prepare the image and private local directory

Use Docker Desktop on macOS or Docker Engine on Linux, Linux containers, Compose 2.30+, Bash or zsh, `curl`, and `tar`. Run as a non-root operator; no source checkout, host Node.js, or build tools are required. Keep Docker running and the device awake when you want it to process jobs. The release image is Linux amd64: ARM devices need amd64 emulation, such as Docker Desktop on Apple Silicon, or the [optional native source build](#optional-source-build).

These are first-install commands. Choose new bundle and private directories outside shared/cloud-synced folders. Stop if a command fails. If the directories already exist, use their saved settings and the [resume procedure](#monitor-stop-and-resume); do not overwrite configuration or regenerate keys. On the same device, the inbox and worker may share an already extracted public bundle while keeping separate private directories.

If you already installed the inbox, set `OYA_NODE_RELEASE` to its tag in this shell without exporting it. For a first install, use the download commands below.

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

The bundle's `image.txt` selects the immutable image digest; public downloads need no GHCR login. See the [release reference and checksum](release-image.md#published-deployment-release). Preserve archive permissions with `tar -xzpf` so public bind-mounted files stay readable under `umask 077`. Keep this guide, the Compose assets, and the image pin from the same release together.

In the same terminal, create the private local directory and select the worker Compose file:

```sh
export OYA_LOCAL_DIR="$HOME/oya-private/local-inbox-node"
export OYA_CONTAINER_USER="$(id -u):$(id -g)"
export COMPOSE_PROJECT_NAME=oya-local-inbox
export COMPOSE_FILE="$OYA_BUNDLE_DIR/node/production/inbox/compose.worker.yaml:$OYA_LOCAL_DIR/image.yaml"
umask 077
mkdir -p "$(dirname "$OYA_LOCAL_DIR")"
mkdir -m 700 "$OYA_LOCAL_DIR"
cat > "$OYA_LOCAL_DIR/image.yaml" <<'YAML'
services:
  node:
    platform: ${OYA_NODE_PLATFORM:?Set OYA_NODE_PLATFORM}
YAML
```

The override selects the Oya image's platform. Kubo uses its native platform. Keep the bundle location and project name stable; the project owns the IPFS volume. Step 3 saves these settings for later terminals.

Define a helper to run the bundled client:

```sh
oya_client() {
  docker run --rm --platform "$OYA_NODE_PLATFORM" --user "$OYA_CONTAINER_USER" \
    --mount "type=bind,src=$OYA_LOCAL_DIR,dst=/private" \
    --entrypoint node "$OYA_NODE_IMAGE" /app/src/inbox/client.mjs "$@"
}
oya_client keygen /private/agent-key
```

Record the printed public agent address. The private key is written only to `agent-key` with mode 0600 and is not mounted into the worker. Existing agents can use an existing key with the new signed envelope. Choose a target such as `my-node`; use the same name throughout both guides.

## 2. Configure one execution mode

For **default Sepolia Ledger mode**, create `$OYA_LOCAL_DIR/node.json` below. Replace `AGENT_ADDRESS` with the approved public message-signing address from step 1. The [existing Ledger and verification evidence](README.md#deployed-sepolia-ledger) are available for this target. Use an operator-approved Sepolia RPC.

```json
{
  "mode": "ledger",
  "host": "0.0.0.0",
  "port": 8787,
  "allowedSigners": ["AGENT_ADDRESS"],
  "ipfsUrl": "http://ipfs:5001",
  "chainId": 11155111,
  "rpcUrl": "https://ethereum-sepolia-rpc.publicnode.com",
  "ledgerContract": "0xe6DeB4B3c31E15DBeA0f932830e2f20Ba2EddAa3",
  "receiptTimeoutMs": 60000,
  "operationTimeoutMs": 180000,
  "gasLimit": 200000,
  "maxFeePerGasWei": "30000000000"
}
```

Generate a separate node account with `oya_client keygen /private/node-key`, record its public address, and fund that address with Sepolia ETH. In a trusted local editor, create `node.env` containing `OYA_NODE_PRIVATE_KEY=` followed by the contents of `node-key`. Use literal, unquoted `KEY=value` lines. Optional complete headers are `OYA_RPC_AUTHORIZATION` and `OYA_IPFS_AUTHORIZATION`. Never use the worker's node account in another transaction-sending process or send its key to the hosted inbox. Keep client and any deployer keys separate. Obtain authorization for testnet gas expenditure before submitting jobs.

For **explicit IPFS-only operation instead**, use this `node.json`, replacing the same client-address placeholder:

```json
{
  "mode": "ipfs",
  "host": "0.0.0.0",
  "port": 8787,
  "allowedSigners": ["AGENT_ADDRESS"],
  "ipfsUrl": "http://ipfs:5001"
}
```

Create an empty private environment file with `touch "$OYA_LOCAL_DIR/node.env"`. Remove Ethereum settings (`chainId`, `ledgerContract`, `rpcUrl`, `receiptTimeoutMs`, `pollIntervalMs`, `gasLimit`, and `maxFeePerGasWei`); IPFS mode rejects them. Configure the client signing key and allowlist.

Use only one configuration path. Preserve existing private settings and saved execution identities. To select another chain in Ledger mode, supply that chain's contract and RPC explicitly rather than relying on Sepolia defaults.

```sh
chmod 600 "$OYA_LOCAL_DIR/node.json" "$OYA_LOCAL_DIR/node.env"
```

## 3. Host and connect the inbox

For an existing worker with a public home store, [migrate existing publications](upgrade-node.md#migrate-to-hosted-publication) before taking home Kubo offline. For a build with hosted publication, confirm the inbox host has disk space for the [hosted publication store](host-inbox.md#hosted-publication-store-source-builds) and can accept TCP and UDP 4001. The source worker runs Kubo offline with no published swarm ports. Use a matching hosted inbox. An older host cannot acknowledge the required pin. Before upgrading an existing installation, follow the [migration checks](host-inbox.md#retention-recovery-and-migration).

Follow [Host the PostgreSQL inbox](host-inbox.md) in a separate terminal on your chosen host, then return to this local-worker terminal. Keep separate terminals even if both roles run on one device, because they select different Compose projects and private directories. The inbox supports bundled PostgreSQL or an existing managed/private database. It needs the same target, agent allowlist, and mode. For default Ledger mode, explicitly configure the same Sepolia chain and Ledger plus the dedicated node's real **public** address. Replace the new inbox template's `REPLACE_WITH_PUBLIC_NODE_ADDRESS` placeholder before starting. Never copy `node-key` or `node.env` to the inbox. The database binds the target to these execution settings.

Copy only the generated `worker-secrets.json` from that setup into `$OYA_LOCAL_DIR` over a trusted channel. This is a shared worker token; the local node does not need the database password. Create `$OYA_LOCAL_DIR/worker.json`:

```json
{
  "url": "https://inbox.example.com",
  "target": "my-node",
  "pollIntervalMs": 5000
}
```

Use your actual HTTPS inbox origin and target. HTTP is allowed only at loopback for testing. For an inbox on the same computer as a Docker worker, use HTTPS with a hostname reachable from that container; its `127.0.0.1` refers to the container itself.

For published bundles that still expose a local swarm port, set `OYA_HTTP_PORT` for worker health (default 8787) or `OYA_IPFS_PORT` for Kubo peers (default 4001, TCP and UDP) in this shell before saving the settings.

```sh
chmod 600 "$OYA_LOCAL_DIR/worker.json" "$OYA_LOCAL_DIR/worker-secrets.json"
{
  printf 'export OYA_BUNDLE_DIR=%q\n' "$OYA_BUNDLE_DIR"
  printf 'export OYA_NODE_IMAGE=%q\n' "$OYA_NODE_IMAGE"
  printf 'export OYA_NODE_PLATFORM=%q\n' "$OYA_NODE_PLATFORM"
  printf 'export OYA_LOCAL_DIR=%q\n' "$OYA_LOCAL_DIR"
  printf 'export OYA_HTTP_PORT=%q\n' "${OYA_HTTP_PORT:-8787}"
  printf 'export OYA_IPFS_PORT=%q\n' "${OYA_IPFS_PORT:-4001}"
  printf 'export OYA_CONTAINER_USER=%q\n' "$OYA_CONTAINER_USER"
  printf 'export COMPOSE_PROJECT_NAME=%q\n' "$COMPOSE_PROJECT_NAME"
  printf 'export COMPOSE_FILE=%q\n' "$COMPOSE_FILE"
} > "$OYA_LOCAL_DIR/compose.env"
chmod 600 "$OYA_LOCAL_DIR/compose.env"
source "$OYA_LOCAL_DIR/compose.env"
docker compose config --quiet
docker compose pull
docker compose up -d --wait --wait-timeout 120
```

The container UID/GID must read the mode-0600 mounts. Copied secrets must belong to the local operator UID used by the worker; retain mode 0600. An unhealthy worker can indicate an inaccessible inbox, mismatched token/identity, or a publication retry; inspect its logs. Stop an old signer before starting a worker using that account.

## 4. Submit and track a message

Obtain authorization to publish the message and, in Ledger mode, spend Sepolia gas. On the agent's device, choose an unused job filename (`job.json` below) and run:

```sh
printf '%s\n' 'Hello from my locally hosted Oya node.' > "$OYA_LOCAL_DIR/message.txt" &&
  oya_client prepare /private/agent-key my-node /private/message.txt /private/job.json &&
  oya_client submit https://inbox.example.com /private/job.json
```

After attempting submission, check the saved job's status even if the inbox did not reply:

```sh
oya_client status https://inbox.example.com /private/job.json
```

`prepare` saves a signed request with a random ID and a seven-day submission/start deadline. If `job.json` already exists, `prepare` stops and `submit` does not run. Keep the existing file. For a new message, use a fresh filename in all three commands. If you retry submission, use **the same job file**. Preparing another ID authorizes another job, including another Ledger transaction. Status reads require the saved signed envelope, even after its deadline. Keep the file private until you intend to publish its contents.

In Ledger mode, require `logged` status and [verify the receipt and `Log` event](testnet-ledger.md) from the configured Ledger for your node and exact CID. In IPFS-only mode, expect `published`. In both modes, [check the local Kubo pin](#check-the-local-kubo-pin).

For a shorter deadline, append `--expires-in 3600` to `oya_client prepare` for one hour. The permitted range is 1–604800 integer seconds. Preparation prints the absolute signed deadline in Unix milliseconds. Keep the sender and inbox clocks synchronized; a sender ahead of the inbox can exceed its seven-day maximum. Existing job files retain their deadlines.

To verify offline delivery, run `docker compose stop node`, prepare a different job file, submit it, and observe `queued`. Run `docker compose start node`; that job becomes `published` or `logged`. Unstarted jobs become `expired` on a worker claim after their deadline. Started jobs continue recovery after the deadline. The hourly agent uses the synchronous API; use it only with the [direct profile](run-direct.md). New senders use this client or the [inbox API](inbox-api.md).

### Check the local Kubo pin

On the worker host, use the Compose settings from step 3 and the CID from job status. Keep Kubo running. `--offline` prevents these commands from fetching a missing message from another peer.

```sh
OYA_MESSAGE_CID='REPLACE_WITH_RETURNED_CID'
docker compose exec -T ipfs ipfs --offline pin ls --type=recursive "/ipfs/$OYA_MESSAGE_CID" &&
  docker compose exec -T ipfs ipfs --offline cat "/ipfs/$OYA_MESSAGE_CID"
```

Check both results:

- `pin ls` must show the exact CID followed by `recursive`. The worker creates a recursive pin. A direct or indirect pin does not establish that result.
- `cat` must return the original signed JSON. Compare the message and verify the client signature. An offline read alone can succeed from an unpinned cache.

If either check fails, keep the saved job and confirm the Compose project, IPFS volume and CID. Retry the checks without submitting a new job. If they still fail, stop and report the mismatch before handoff. Pinning by hand would hide the failure.

To check availability beyond this host, test retrieval from an independent peer.

## Monitor, stop, and resume

In a new terminal, load the saved settings first (adjust the path if you chose a different directory). Define the `oya_client` function from step 1 again when sending messages.

```sh
source "$HOME/oya-private/local-inbox-node/compose.env"
docker compose logs -f --tail 100 node
docker stats
curl -fsS "http://127.0.0.1:${OYA_HTTP_PORT:-8787}/healthz"
docker compose stop
docker compose start
```

Stop the foreground log or stats viewer with Ctrl-C to run the next command.

Logs show idle, claim, IPFS publication, pending Ledger transaction, result, and retry events with request IDs and public results. They omit message bodies, tokens, keys, RPC credentials, and raw transaction bytes. Health reports role, mode, activity, last inbox poll, and completions since startup. Port 8787 is monitoring-only in worker mode. `docker stats` shows CPU, memory, network, and disk I/O. Closing the log viewer does not stop the node.

The worker and Kubo restart with Docker unless deliberately stopped. Sleep suspends processing while the independently hosted inbox keeps receiving jobs. Preserve the IPFS volume: `down --volumes` deletes it. Back up IPFS data, settings, keys, and PostgreSQL separately.

One target executes one job at a time. Transient failures retry; ten attempts before a transaction checkpoint produce `failed`. Once a transaction is saved, unknown outcomes remain `processing` with `awaiting_reconciliation` and block later jobs. Recovery checks its receipt and can resend the same signed bytes. It never selects a new nonce or replaces fees automatically. Investigate the saved hash, RPC, funding, and fees; do not delete the row or submit another ID to clear it. A mined revert is terminal. Missing/malformed Ledger events remain unresolved. Results use receipt verification without additional finality confirmations.

For upgrades, use [Verified release upgrades](upgrade-node.md). You can [ask an agent to upgrade both hosts and switch to Sepolia in one request](deploy-with-agent.md#upgrade-and-switch-to-sepolia). The release helper preserves private configuration and execution identity. Changing mode, chain, contract, or node account requires a new target after reconciling the old one. Use the Keychain helper for Keychain workers. Pending work resumes from PostgreSQL. Never restore an older database to clear an uncertain transaction. Do not share a Ledger account across targets or direct nodes. Moving devices also requires transferring IPFS storage or arranging replication.

To migrate from direct HTTP, stop senders, drain active work, reconcile uncertain transactions, and stop the old node. Requests are not automatically imported. Preserve its IPFS volume: explicitly map the worker's `ipfs-data` to the existing volume or copy the repository before switching. Create a new inbox target; never let the old HTTP signer and new worker run concurrently with the same key.

## Keep a macOS node online

The worker runs only while Docker Desktop runs. These habits keep a Mac node available:

- **Use one account for Docker.** Docker Desktop runs in one macOS user session at a time. If it is open in another account, startup reports "Lingering processes detected." Quit Docker Desktop in the other account, then open it in the node account.
- **Switch users instead of logging out.** With a dedicated node account, use the Apple menu to switch to your main account. Logging out of the node account stops Docker and the worker.
- **Prevent sleep while plugged in.** In System Settings → Battery → Options, turn on "Prevent automatic sleeping on power adapter when the display is off," or run `caffeinate -i` in a terminal. Sleep pauses processing; the inbox keeps queuing jobs until their deadlines.
- **Restart after a reboot.** Log in to the node account so Docker starts, then check health with `curl -fsS "http://127.0.0.1:${OYA_HTTP_PORT:-8787}/healthz"`.

## Optional source build

For a native build or an unreleased reviewed revision, replace the download/pull block in step 1 with the following commands from the repository root. Then continue with the private-directory setup and remaining steps. The same preparation can be used on the inbox host before its private-directory setup. The release bundle contains deployment assets rather than build inputs, so this option requires a source checkout.

```sh
docker build -t oya-node:local node/production
export OYA_BUNDLE_DIR="$PWD"
export OYA_NODE_IMAGE=oya-node:local
export OYA_NODE_PLATFORM="$(docker image inspect oya-node:local --format '{{.Os}}/{{.Architecture}}')"
```

For this locally built image, replace `docker compose pull` with `docker compose pull ipfs` on the worker or `docker compose pull postgres proxy` on an inbox host with the bundled database (`docker compose pull proxy` for an external database). This pulls only the supporting services. Keep using the Compose files from the same checkout as the build.
