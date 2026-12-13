# Set up your Oya Node with a coding agent

**[Agent-first](#task-to-give-your-agent)** · Open the release folder in your coding agent and paste one prompt. Your agent can help you choose hosting.

**[Human-first](#what-youre-setting-up)** · Read how it works and choose a mode first. To run the commands yourself, follow [Run locally](run-locally.md).

Already running a node? Use your saved [operating instructions](#private-handoff-and-daily-operation) or [upgrade an existing installation](upgrade-node.md).

## What you're setting up

Your computer runs a **worker** that checks signed messages from senders you approve. It publishes accepted messages to IPFS, a network for sharing files. Each message gets a content identifier (CID) that you can use to retrieve it.

A separate **inbox** receives messages over HTTPS and stores them in a PostgreSQL database. It keeps accepting work while your computer sleeps. Your worker checks for messages when it wakes up. You can use an existing server or have the agent suggest hosting within your budget.

## What you'll need

| You need | How to get started |
| --- | --- |
| A Mac or Linux computer | Start Docker with Compose 2.30 or newer. Apple Silicon and other ARM devices need AMD64 emulation for the released image. |
| A coding agent (optional) | For agent-first setup, use an agent that can open a folder and run local commands. You can give it access to the inbox host later. |
| A place to run the inbox | Bring a Linux server or set a monthly budget. Ask about ongoing costs before renting a server. |
| A hostname for the inbox | Use a domain you control or ask the agent to help reserve a free hostname. |
| A sender | Choose whose messages to accept. The agent can generate a local test sender key with your permission. |

You can leave any of these decisions open when you paste the prompt. Enter credentials in your own trusted tools. Share only Keychain item names or protected file paths with the agent.

## Choose your operating mode

Both modes verify signed messages and publish them to IPFS. Use harmless test content that you are willing to make public.

| | Sepolia Ledger (default) | IPFS-only |
| --- | --- | --- |
| What happens after publication? | Your node also records the CID on Ethereum's Sepolia test network. | Your node reports the CID directly. |
| What else do I need? | An approved Ethereum connection (RPC) and a separate local node key funded with Sepolia test ETH. | No Ethereum connection, node key or gas. |
| Successful job | `logged` with a transaction hash | `published` with a CID |

The sender key signs messages. The separate node key signs Ledger transactions and stays on your device. The agent can help you obtain test ETH and verify funding before you approve a transaction.

## Task to give your agent

Already verified and extracted your download? Start at step 3. To run the commands yourself, switch to the [human-first guide](run-locally.md).

1. **Download** the `oya-node-vVERSION.tar.gz` archive from the [node release](https://github.com/oyaprotocol/oya-commitments/releases/latest). Keep the release notes open.
2. **Verify and extract.** In the download directory, run `shasum -a 256 FILE` on macOS or `sha256sum FILE` on Linux. Replace `FILE` with the archive name. If the result matches the SHA-256 in the release notes, create an empty folder and run `tar -xzpf FILE -C FOLDER` using the actual names. Stop if the checksums differ.
3. **Open the extracted folder** containing `node/` and `skills/` in your coding agent. Keep this folder in a stable location. For older downloads without `skills/`, open a [current repository checkout](https://github.com/oyaprotocol/oya-commitments) and tell the agent which version you downloaded.
4. **Paste this prompt as written.** Add choices you've already made or use the [advanced prompt](#advanced-deployment-options).

```text
Help me set up an Oya Node on this computer. Read skills/deploy-node/SKILL.md
and node/production/deploy-with-agent.md in the folder I opened.

Check compatibility and preserve any existing installation, keys and settings.
Explain what runs here, what needs hosting and what it will cost.
Help me choose Sepolia Ledger or IPFS-only and decide who can send messages.

Use secure references. Never ask me to paste secrets into chat.
Get my approval before creating resources, incurring costs, generating signing
keys, publishing test messages or spending Sepolia gas.

Within the scope I approve, use the verified release on both hosts, complete
the setup and run the guide's acceptance checks. Show me what passed, what
remains and where to find my private instructions for daily use and recovery.
```

## How to know your node is working

Ask the agent to show you one signed test message. It should stay `queued` while the worker is stopped, then reach `logged` or `published` after startup. Check that the agent retrieved the same signed content using its CID. In Ledger mode, ask to see the verified transaction receipt too.

The agent should also report the [full checks](#acceptance-before-handoff), including rejected requests, restarts and restoring a backup. If you haven't approved a test or the node needs funding, the agent should tell you which checks remain incomplete.

## Starting, stopping and monitoring your node

Use the private instructions the agent left for your installation. They should include the exact commands to check status, send messages, stop, restart and recover from a backup.

- **macOS Keychain** · Use the [Keychain helper](#start-or-stop-a-keychain-worker) after reboot or failure. macOS may ask for approval. Automatic worker restart is disabled.
- **Persistent token file** · Use the [Compose commands for your worker](run-locally.md#monitor-stop-and-resume).

Keep Docker running and your computer awake to process messages. The inbox can hold work subject to its queue limits. New client jobs have seven days to start by default. A file stored only on your computer may be unavailable while it sleeps. A rented inbox server continues to cost money even when your worker is stopped.

For an existing node, see [host status](operator-status.md) for checks using a private profile and Node.js 24+. [Peer reception](peers/receive.md) is optional. Enabling an installed registry authorizes every member to request publication.

## Advanced deployment options

Use this prompt if you already know your hosting and authorization limits. Fill in the brackets or mark choices as undecided. For IPFS-only, skip the Ledger lines. Keep any existing installation's mode and identity.

```text
Read skills/deploy-node/SKILL.md and the deployment guides. Set up a local
Oya worker and a separately hosted PostgreSQL inbox using one verified release.
Mode for a new installation: [Sepolia Ledger (default) or IPFS-only].
Hosting: [existing SSH alias or provider, region and monthly budget].
Inbox hostname: [reserved hostname or help me choose].
Provisioning authorization: [permitted resources and spending limit or plan only].
Credentials: [secure item names or protected file paths, or help me prepare them].
Message senders: [approved public addresses or permission to generate a sender key].
Worker token storage: [macOS Keychain or protected runtime files].
Test publication: [approved test messages or no publication].

Ledger only: use the deployed Sepolia target in node/production/README.md
(chain 11155111, Ledger 0xe6DeB4B3c31E15DBeA0f932830e2f20Ba2EddAa3).
RPC: [approve the documented default or supply an approved Sepolia endpoint].
Dedicated local node key: [secure reference or permission to generate one].
Confirm its public address and Sepolia funding. Only its public address goes
to the inbox. Use the existing contract.
Sepolia transactions: [approved tests and gas budget or no broadcast].

Preserve existing installations, keys and target identities. Replace sample
sender addresses with approved ones. Use secure references only. Continue
within the agreed scope and ask only for missing access or scope changes.
Perform the full acceptance checks, document any incomplete tests and leave
private operating, recovery and resource records.
```

## Technical reference for coding agents

Follow the [deployment skill](../../skills/deploy-node/SKILL.md) and the [worker](run-locally.md) and [inbox](host-inbox.md) guides. Use [the deployed Ledger](README.md#deployed-sepolia-ledger) for the default Sepolia mode. For explicitly selected IPFS-only operation, set `ipfs` on both hosts and omit Ethereum settings. For existing installations, follow [verified upgrades](upgrade-node.md), preserve state and reconcile transaction checkpoints before rollback.

[Inputs](#what-you-supply) · [Credentials](#keychain-and-runtime-secrets-are-different) · [Deployment](#work-the-agent-performs) · [Acceptance checks](#acceptance-before-handoff) · [Handoff](#private-handoff-and-daily-operation)

### What you supply

| Input | Default Sepolia Ledger deployment |
| --- | --- |
| Local device | Docker running, enough storage, permission to create private installation files |
| Inbox hosting | Existing Linux host with SSH access, or explicit provider and spending authorization |
| DNS | A registered hostname and permission to point it at the inbox host |
| Access | Credential references, an existing SSH identity, or authenticated provider tooling |
| Message senders | Existing public signer addresses, or permission to generate a local sender key |
| Node signer | Separate dedicated local key reference or generation authorization, public address, and Sepolia ETH funding |
| Ethereum access | Approve the [default Sepolia RPC and Ledger](README.md#deployed-sepolia-ledger), or supply another approved Sepolia RPC |
| Broadcast scope | Explicit authorization for testnet transactions and the acceptance checks' gas expenditure |

Keep the node key local and put its public address into the matching inbox execution identity. Deploying a separate contract or spending blockchain funds needs its own established scope. For IPFS-only operation, configure a client signing key, allowlist, and Kubo.

One inexpensive experimental example is a Linode Nanode with 1 GiB RAM, bundled PostgreSQL, and a free DuckDNS hostname. The provider's plan API and [pricing](https://www.akamai.com/cloud/pricing/cpu) listed a $5/month base price on 2026-10-25, before taxes and usage overages. Recheck price and capacity before purchase. Paid backups and managed databases are additional choices. Measure memory, swap, disk, and queue behavior on the actual host before treating this size as adequate for a workload. An existing server, another VM provider, FreeDNS, or your own domain can use the same deployment assets.

For the Linode/DuckDNS example, gather only:

1. A short-lived Linode token with `linodes:read_write` and `firewall:read_write`, issued by an account allowed to provision those resources. Public plan, image, and region metadata needs no token. Supply a generated SSH public key directly at creation; account-profile key access is unnecessary.
2. A DuckDNS account token and an already reserved hostname. Its API updates an existing name; the agent cannot assume a token reserves a name.

Account signup, billing verification, MFA, and credential entry happen in your own trusted interfaces. Do not paste passwords, tokens, private keys, or database connection strings into chat.

### Keychain and runtime secrets are different

For a worker token, go to [Store the worker token in Keychain](#store-the-worker-token-in-keychain) or [Start or stop a Keychain worker](#start-or-stop-a-keychain-worker).

On macOS, store provisioning tokens as generic-password items in Keychain. In your own terminal, these commands prompt for each value without placing it in shell history. They create new items and do not overwrite existing entries:

```sh
/usr/bin/security add-generic-password -a oya-deploy -s oya-deploy-linode -T "" -w
/usr/bin/security add-generic-password -a oya-deploy -s oya-deploy-duckdns -T "" -w
```

Tell the agent the account and service names. An item saved only in the Passwords app is not necessarily available under these generic-password identifiers; use the explicit items above or another supported secure handoff. macOS may ask you to approve retrieval. The agent should capture the retrieval subprocess's output inside its provisioning program, make HTTPS requests there, and report sanitized results only. Never run a standalone secret-printing retrieval through an agent tool. Do not enable shell tracing, log authorization headers, or print API exception URLs. DuckDNS puts its token in the request URL; build that URL in memory and redact failures. Set its `ip` explicitly to the server address, not the local device's detected address.

The runtime reads application secrets from files. The Keychain helper creates a temporary local file for startup and removes it when the worker is healthy.

| Secret | Location and use |
| --- | --- |
| Provider/DNS tokens | Keychain or another operator-selected credential store; provisioning only |
| SSH private key | Local protected key file or existing SSH agent; server administration |
| Sender key | Local protected file; the sender client signs messages; the worker does not mount it |
| Worker token | Protected inbox file and either a persistent local file or a temporary mount from macOS Keychain. Authorizes claiming work and reporting results. |
| Database password | Inbox host only; PostgreSQL and inbox connection |
| Ledger node key, if used | Local runtime secret file; never needed by the inbox host |

Use mode 0700 for private directories and 0600 for secret files, outside Git and shared or cloud-synced folders. The worker mounts only its required files read-only. These permissions restrict other users; they do **not** provide Keychain encryption or approval prompts. Programs running as the owning account, host administrators, Docker administrators, and the authorized container can access the relevant files. Read-only mounting prevents container writes; it does not conceal the secret from the application. Disk encryption, when enabled, protects a locked device but not a running application with access.

### Store the worker token in Keychain

On macOS, use Python 3 with the bundled [Keychain helper](scripts/keychain-worker.py) and [Compose overlay](inbox/compose.keychain-worker.yaml). Run the commands from the extracted folder containing `node/production/` or a current checkout. The helper stores only the worker token in Keychain. Sender and SSH keys and any Ledger runtime secrets keep their existing storage.

The helper also supports the v0.3.0 runtime. That older bundle lacks both files. To keep that installation, copy both files from the current release, preserving the sibling `scripts/` and `inbox/` directories.

The helper's `store` command accepts `worker-secrets.json` through standard input and refuses to overwrite an existing Keychain item. An agent can capture the file over authenticated SSH and pipe its bytes directly to the helper, without a local plaintext copy. The helper uses [Apple's security tool stdin interface](https://github.com/apple-oss-distributions/Security/blob/main/SecurityTool/macOS/security.1), captures its output, and disables default application trust for the new item. Never put the token itself in the shell command. For example, with an existing trusted `inbox-host` SSH alias and the actual remote private path substituted:

```sh
set -o pipefail
ssh inbox-host 'cat /absolute/private/inbox/worker-secrets.json' |
  python3 node/production/scripts/keychain-worker.py store \
    --account oya-deploy --service oya-deploy-worker
```

### Start or stop a Keychain worker

Run the chosen command from the extracted folder after loading the worker's private `compose.env` as described in [daily operation](#private-handoff-and-daily-operation). Use the account and service names saved during setup.

**Start the worker**

```sh
python3 node/production/scripts/keychain-worker.py start \
  --account oya-deploy --service oya-deploy-worker
```

**Stop the worker**

```sh
python3 node/production/scripts/keychain-worker.py stop \
  --account oya-deploy --service oya-deploy-worker
```

At startup, macOS may request permission or unlocking. The helper creates a mode-0600 temporary file under the private installation's `.keychain-runtime` directory, mounts it read-only, and removes the host file after the worker is healthy. Docker and the worker may retain the mounted content/in-memory token until the container is removed. `stop` stops and removes only the worker container, preserving Kubo and volumes. The overlay disables automatic worker restart; use the helper after reboot or failure. Repeated `start` on a running helper-managed worker does not reread Keychain. If migrating an already running worker, stop it first; remove any obsolete persistent token file only after verifying the Keychain copy and preserving required recovery access.

Temporary disk storage is plaintext while present, and unlinking is not secure erasure. A forced termination during startup can leave the temporary file until the next helper operation; it remains restricted to the owner. The helper serializes operations, reclaims stale runtime files after removing the old worker container, cleans up failed starts, and reports if shutdown could not be confirmed. It does not weaken Keychain controls to permit unattended restart or promise that a running consumer cannot access its secret.

On other systems, use the operator's credential manager or protected files with equivalent permissions/ACLs. Avoid credentials in command arguments, Docker environment variables, generated Compose output, or committed configuration. Generate application credentials during deployment rather than asking the operator to gather them separately. Preserve existing credentials on retries.

### Work the agent performs

1. **Discover and record.** Follow the skill for the opened folder. Keep a private deployment plan for both hosts. Inventory the selected Docker context, daemon architecture, relevant containers/volumes, ports, and installation directories. Read only necessary configuration fields; full environment and container dumps can expose secrets. Save private resource IDs, SSH identity, release, targets, paths, and completed steps so another session can resume.
2. **Verify the release.** Reuse a verified extracted release. On each new host, compare the same archive with the published SHA-256 before extraction. Check the immutable image reference on both hosts. Follow the [release guide](release-image.md). Use `tar -xzpf` under `umask 077` to retain readable public assets. Set the container UID/GID to match private-file ownership. The released Oya image requires Linux amd64; inspect the Docker daemon architecture and use the documented platform override on ARM. Kubo can use its native image.
3. **Provision within scope.** Recheck provider price, region capacity, existing resource labels/IDs, and any paid add-ons before creation. After a timeout, query for an existing instance before retrying. Allow public TCP 80/443, restrict SSH to the operator's administration network, and leave PostgreSQL and health ports private. Verify the SSH host key through an authenticated provider channel; do not disable host-key verification. An authenticated cloud-init path can install a generated host key whose public half is pinned locally. Protect its private material and user data.
4. **Configure both roles.** Match the target, approved sender addresses and execution mode. For Ledger mode, set the Sepolia values explicitly with older images and replace `REPLACE_WITH_PUBLIC_NODE_ADDRESS` with the dedicated node's public address. Keep its private key local. Generate database credentials on the inbox host and transfer only the worker token over authenticated SSH. Set the worker's `url` to the HTTPS origin. Use `databaseTls: false` only with the bundled private-network PostgreSQL service. A separate service needs verified TLS. Save separate private `compose.env` files for the two hosts.
5. **Preserve existing storage.** Back up an existing stopped Kubo volume before reuse. Reference it explicitly as an external volume if changing Compose projects. Never start two Kubo containers against the same repository. Preserve old keys, target identity, database volumes, and project names. Do not rerun initialization over existing secret files or use `down --volumes` to solve startup problems.
6. **Start and verify.** Check Compose without printing it, start the inbox stack, confirm database health locally, validate public HTTPS, then perform the acceptance sequence below. Keep logs sanitized. An empty public `/` or `/healthz` response is expected: the proxy exposes only the API routes.

The [local guide](run-locally.md) has the worker configuration, client commands, and mode selection. The [inbox guide](host-inbox.md) has PostgreSQL, HTTPS, capacity, pruning, migration, and backup instructions. Use them rather than independently inventing another config format. New deployments do not require rebuilding or publishing an image when the selected release already supports the feature.

### Acceptance before handoff

Get permission to publish harmless test content to IPFS in either mode. Ledger mode also requires explicit approval for Sepolia transactions and gas, and a funded node key. If a required approval or funding is missing, stop before submission and report acceptance as incomplete. Record results privately without credentials.

- Verify HTTPS using normal certificate validation. The public health route should be unavailable, an unauthenticated worker request rejected, and a correctly signed request from an unlisted sender rejected.
- With the local worker stopped, prepare and save an authorized envelope, submit it through the public hostname, and observe `queued`. Restart the inbox/database in a controlled way and verify that the same job remains.
- Start the worker and wait for `logged` with a verified Sepolia Ledger receipt and matching event, or `published` in explicitly selected IPFS-only mode. Follow the [receipt evidence checklist](testnet-ledger.md#controlled-live-acceptance). Retrieve the CID through local Kubo and compare the exact signed message and client signature with the submitted message.
- Submit the same saved envelope again and verify its request identity and result remain unchanged. Do not prepare a fresh request to retry uncertain work.
- Restart the selected worker and verify health and retained results. Check memory, swap, disk, container health/restarts, and logs under startup and message processing.
- Create a protected PostgreSQL dump, copy it to another device, and restore into an isolated database. Compare job state there. Never test restoration by rolling back the live database.

Local retrieval proves publication and local pinning. It does not prove that another IPFS peer can retrieve the CID. Test from an independent peer before claiming public content availability, and arrange replication if availability while the local device sleeps matters. The remote inbox can keep accepting work while the worker is offline, subject to capacity and signed job deadlines. Default client jobs expire after seven days; offline work is not retained for execution indefinitely.

### Private handoff and daily operation

Leave an installation record outside the checkout with the actual host, provider resource IDs, billing selections, firewall restrictions, release/digest, SSH identity, target, public signer addresses, Compose projects, storage volumes, credential **references**, and check results. Record all resources created even if deployment is incomplete. Include exact commands or private wrappers for monitoring, submission, stopping, restarting, backing up, and restoring. Another agent should be able to resume using this record without regenerating keys.

In a new terminal, set `OYA_COMPOSE_ENV` to the private settings file for the desired role:

```sh
source "$OYA_COMPOSE_ENV"
docker compose ps
docker compose logs -f --tail 100 node  # Local worker; Ctrl-C only stops following logs.
```

For the inbox role, follow `inbox` instead of `node`. With persistent runtime files, local `docker compose stop node` pauses processing and `docker compose start node` resumes it. With Keychain-backed startup, use the helper's `stop` and `start` commands instead; the temporary token mount is no longer present after startup. Starting Docker and the device being awake are prerequisites. `docker stats --no-stream` shows resource use. Recreate containers after changing mounts/configuration as described in the role guides; plain `start` does not reload the Compose model.

Record the actual backup frequency and last successful independent copy. A one-time verified dump is not an automatic backup schedule. For a low-cost experiment, a local scheduled job can copy private dumps when the device is online; missed runs leave a recovery gap. Back up configuration/credentials and IPFS storage separately. Protect dumps because they contain signed messages and may contain broadcastable Ledger transaction checkpoints. Use the documented prune command if retention cleanup is desired; it is not scheduled by default.

If the operator's public IP changes, update the restricted SSH firewall through authenticated provider access. If the server IP changes, update DNS and verify TLS before resuming workers. Preserve the pinned host key unless a replacement is independently verified.

Stopping containers does not stop VM billing. End an experiment by retaining needed backups and explicitly authorizing destruction of its paid resources; removing the DNS record alone does not remove the server. Treat database rollback and unresolved Ledger transactions according to the [recovery instructions](host-inbox.md#retention-recovery-and-migration).
