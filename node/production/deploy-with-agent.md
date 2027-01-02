# Deploy a local Oya node with an agent

- **[Agent-first](#task-to-give-your-agent)** — Copy a prompt into your coding agent. It can help you choose hosting and walk you through setup.
- **[Human-first](run-locally.md)** — Follow the commands yourself to set up the local worker and [host the inbox](host-inbox.md).
- **[Upgrade an existing node to Sepolia](#upgrade-and-switch-to-sepolia)** — Give your agent one instruction for both hosts.

## Upgrade and switch to Sepolia

An ordinary upgrade keeps the current mode. If you request an upgrade **and** a switch from IPFS-only to Sepolia, the agent handles both hosts without asking you to confirm the switch again.

This example authorizes ongoing logging for one local sender and one public test. It uses an existing funded node key and caps [execution gas](gas-policy.md) at 0.006 Sepolia ETH per transaction. Adjust the sender, limits and test permission before sending it.

```text
Follow node/production/upgrade-node.md to upgrade my IPFS-only node on both
hosts to the latest verified release and switch it to Sepolia. Use the default
Sepolia RPC and Ledger, my existing node key and only my local sender.
Log that sender's messages with a gas limit of 200,000 and a fee cap of
30 gwei per gas. Send one public test, verify delivery and leave one worker
running.
```

The agent uses your private installation record and asks only for missing access, inputs or actions outside your instructions. The [switch procedure](upgrade-node.md#switch-from-ipfs-only-to-sepolia) keeps your node and its data. The inbox needs a new target name because the old name is tied to IPFS-only processing. The agent updates the inbox, worker and local sending instructions together. Other senders need the new name for future requests.

For [daily Mycelium checks](peers/README.md#run-the-local-mycelium-day-check-on-a-designated-worker), include that request and permission for daily signals in the same instruction. The selected image must designate the node signer with the new target and matching inbox URL. Include the node signer among permitted senders for its self-test.

For a Mycelium sender, configure the approved read RPC and use automatic hosted IPFS verification unless the operator chose a custom reader. [Verify a known remote message](peers/README.md#verify-the-mycelium-reader) after setup or upgrade. Record the reader type and result in the private handoff.

## Quick start

Your computer runs a **worker** that checks signed messages from senders you approve. It uses Kubo to publish each message to IPFS, a file-sharing network. You can retrieve the message using its content identifier (CID).

A separate **inbox** receives messages over HTTPS and stores them in PostgreSQL. It keeps accepting messages while your computer sleeps. When your computer wakes and the worker is running again, it picks up queued messages that haven't expired.

Start Docker with Compose 2.30 or newer on your Mac or Linux computer. For the inbox, you can use an existing Linux server and hostname or ask the agent for options within your monthly budget.

| Mode | What you need in addition to a sender key | Successful test |
| --- | --- | --- |
| Sepolia Ledger (default) | An approved Ethereum connection (RPC) and a separate local node key funded with Sepolia test ETH | `logged` with a verified receipt for the CID on the [Sepolia Ledger](README.md#deployed-sepolia-ledger) |
| IPFS-only | No Ethereum connection, node key or gas required | `published` with a CID |

For full participation in the public testnet, we recommend [accepting daily checks from designated Mycelium senders](peers/README.md#identify-mycelium-senders). Ask your agent to show you the addresses before you decide. Each approved sender can submit ordinary publication jobs that use your Sepolia gas in Ledger mode. [Enabling the whole registry](peers/receive.md) grants that permission to every listed address.

## Task to give your agent

1. [Verify and extract the download](release-image.md#published-deployment-release). It includes the setup guides.
2. Open the folder containing `node/production/` in a coding agent that can run local commands. If you want to use the optional [deployment skill](https://github.com/oyaprotocol/oya-commitments/blob/main/skills/deploy-node/SKILL.md), open a repository checkout instead.
3. Paste the prompt below as written. You can decide on hosting and permissions as you go. Share only [credential references](#keychain-and-runtime-secrets-are-different) such as Keychain item names or protected file paths. Never paste secrets into chat.

```text
Help me set up an Oya Node. Read deploy-with-agent.md, run-locally.md and
host-inbox.md in node/production/. If working from a repository checkout,
also follow skills/deploy-node/SKILL.md.

Check compatibility and preserve existing installations, keys and settings.
Help me choose between Sepolia Ledger and IPFS-only. Ask where to host
the inbox, which hostname to use and whose messages to accept.
Explain ongoing costs. Use secure credential references. Ask only for
permissions I haven't given for provisioning, costs, key generation,
public test messages or Sepolia gas.

Use the verified download and its pinned image on both hosts. From a
checkout, use the latest stable release. Complete setup and run the guide's
acceptance checks within the scope I approve. Report what passed and what
remains. Leave private instructions for daily use, backups and recovery.
```

**How to tell it worked**

Ask the agent to show you one signed test message with content you are willing to make public. It should stay `queued` while the worker is stopped, then reach `logged` or `published` after startup. Check that the agent retrieved the same signed message using its CID. The [full checks](#acceptance-before-handoff) also cover unauthorized senders, restarts and backup restoration.

## Advanced deployment options

If you already know your hosting and spending limits, use this detailed Sepolia prompt instead. Fill in the brackets or mark choices as undecided. For IPFS-only setup, use the short prompt above and specify IPFS-only.

```text
Read the guides in node/production/. In a repository checkout, also follow
skills/deploy-node/SKILL.md.
Deploy a Sepolia Ledger local Oya worker and a separately hosted PostgreSQL inbox.
Use the existing deployed target documented in node/production/README.md:
chainId 11155111, Ledger 0xe6DeB4B3c31E15DBeA0f932830e2f20Ba2EddAa3,
RPC https://ethereum-sepolia-rpc.publicnode.com unless I approve another
Sepolia endpoint. Do not deploy a new contract.
Hosting: [existing SSH alias, or provider, region preference, and monthly budget;
if undecided, propose options within my budget before creating resources].
Provisioning authorization: [resources and spending limit, or plan only].
Sepolia broadcast authorization: [approved tests and gas budget, or no broadcast].
Dedicated node signer: [secure local key reference, or permission to generate
one; confirm its public address and Sepolia funding before publication].
Inbox hostname: [registered hostname, or help me choose one].
Credentials: [Keychain item references or protected file paths; if not ready,
tell me which credentials and scopes I need and how to store them securely].
Message senders: [approved public addresses, or generate a local sender key].
Local worker credential: [Keychain on macOS, or protected runtime files].
Preserve existing keys and data. Keep the current mode unless I request a
switch. For an upgrade with a switch, follow upgrade-node.md on both hosts.
Use the same verified release and pinned image on both hosts. Keep the node
key local. Configure its public address in the inbox and replace sample grants.
Verify HTTPS, unauthorized access rejection, offline queuing, publication,
the Ledger receipt/event, content retrieval, restart persistence, and backup
restoration. If broadcast is not authorized, report that acceptance is incomplete.
Leave private monitoring, restart, backup, recovery, and resource records.
Continue within this scope; ask only for missing access or scope changes.
```

For an existing installation, use [Verified release upgrades](upgrade-node.md). When moving from home-only storage to hosted publication, [stage both roles](upgrade-node.md#migrate-to-hosted-publication) and confirm approval of the public inventory before importing. Keep workers stopped until the hosted copies and inbox state are verified. Follow the [Sepolia switch procedure](upgrade-node.md#switch-from-ipfs-only-to-sepolia) when requested. Retain recovery records and reconcile transaction checkpoints before any rollback.

After setup, use the private handoff record for commands to monitor, send messages, stop/start, and back up your installation. Docker must be running and the local device awake to process jobs. The inbox can accept work while it is offline, subject to queue limits and job deadlines; default client jobs expire after seven days. Keychain-backed workers require the startup helper after a reboot or failure and may prompt for approval. A local IPFS pin alone does not guarantee retrieval while the device sleeps.

Check an existing node with [key-free host status](operator-status.md), using a private profile and Node.js 24+.

The rest of this guide is reference material for the operator and agent: [inputs](#what-you-supply), [credential storage](#keychain-and-runtime-secrets-are-different), [deployment work](#work-the-agent-performs), [acceptance](#acceptance-before-handoff), and [daily operation](#private-handoff-and-daily-operation).

## What you supply

| Input | Default Sepolia Ledger deployment |
| --- | --- |
| Local device | Docker running, enough storage, permission to create private installation files |
| Inbox hosting | Existing Linux host with SSH access, or explicit provider and spending authorization |
| Inbox host for source builds | A matching inbox for the offline worker, storage for the [hosted publication store](host-inbox.md#hosted-publication-store-source-builds) and permission to open TCP and UDP 4001 for the public peer |
| DNS | A registered hostname and permission to point it at the inbox host |
| Access | Credential references, an existing SSH identity, or authenticated provider tooling |
| Message senders | Existing public signer addresses, or permission to generate a local sender key |
| Node signer | Separate dedicated local key reference or generation authorization, public address, and Sepolia ETH funding |
| Ethereum access | Approve the [default Sepolia RPC and Ledger](README.md#deployed-sepolia-ledger), or supply another approved Sepolia RPC |
| Broadcast scope | Explicit authorization for testnet transactions and the acceptance checks' gas expenditure |

Keep the node key local and put its public address into the matching inbox execution identity. You can authorize gas expenditure and specify its limits in your deployment request. Deploying a separate contract requires explicit authorization. For IPFS-only operation, configure a client signing key, allowlist, and Kubo.

One inexpensive experimental example is a Linode Nanode with 1 GiB RAM, bundled PostgreSQL, and a free DuckDNS hostname. The provider's plan API and [pricing](https://www.akamai.com/cloud/pricing/cpu) listed a $5/month base price on 2026-10-25, before taxes and usage overages. Recheck price and capacity before purchase. Paid backups and managed databases are additional choices. Measure memory, swap, disk, and queue behavior on the actual host before treating this size as adequate for a workload. An existing server, another VM provider, FreeDNS, or your own domain can use the same deployment assets.

For the Linode/DuckDNS example, gather only:

1. A short-lived Linode token with `linodes:read_write` and `firewall:read_write`, issued by an account allowed to provision those resources. Public plan, image, and region metadata needs no token. Supply a generated SSH public key directly at creation; account-profile key access is unnecessary.
2. A DuckDNS account token and an already reserved hostname. Its API updates an existing name; the agent cannot assume a token reserves a name.

Account signup, billing verification, MFA, and credential entry happen in your own trusted interfaces. Do not paste passwords, tokens, private keys, or database connection strings into chat.

## Keychain and runtime secrets are different

On macOS, store provisioning tokens as generic-password items in Keychain. In your own terminal, these commands prompt for each value without placing it in shell history. They create new items and do not overwrite existing entries:

```sh
/usr/bin/security add-generic-password -a oya-deploy -s oya-deploy-linode -T "" -w
/usr/bin/security add-generic-password -a oya-deploy -s oya-deploy-duckdns -T "" -w
```

Tell the agent the account and service names. An item saved only in the Passwords app is not necessarily available under these generic-password identifiers; use the explicit items above or another supported secure handoff. macOS may ask you to approve retrieval. The agent should capture the retrieval subprocess's output inside its provisioning program, make HTTPS requests there, and report sanitized results only. Never run a standalone secret-printing retrieval through an agent tool. Do not enable shell tracing, log authorization headers, or print API exception URLs. DuckDNS puts its token in the request URL; build that URL in memory and redact failures. Set its `ip` explicitly to the server address, not the local device's detected address.

The current released runtime reads application secrets from files:

| Secret | Location and use |
| --- | --- |
| Provider/DNS tokens | Keychain or another operator-selected credential store; provisioning only |
| SSH private key | Local protected key file or existing SSH agent; server administration |
| Sender key | Local protected file; the sender client signs messages; the worker does not mount it |
| Worker token | Protected files on both hosts; authorizes claiming work and reporting results |
| Database password | Inbox host only; PostgreSQL and inbox connection |
| Ledger node key, if used | Local runtime secret file; never needed by the inbox host |

Use mode 0700 for private directories and 0600 for secret files, outside Git and shared or cloud-synced folders. The worker mounts only its required files read-only. These permissions restrict other users; they do **not** provide Keychain encryption or approval prompts. Programs running as the owning account, host administrators, Docker administrators, and the authorized container can access the relevant files. Read-only mounting prevents container writes; it does not conceal the secret from the application. Disk encryption, when enabled, protects a locked device but not a running application with access.

For macOS operators who prefer Keychain, the current bundle includes [keychain-worker.py](scripts/keychain-worker.py) and its [Compose overlay](inbox/compose.keychain-worker.yaml). Run the commands below from the extracted bundle root containing `node/production/`, or from a current repository checkout. Python 3 is required on the host. The helper stores the worker token in Keychain and, optionally, the Ledger node key; sender/SSH keys and other runtime secrets retain their existing storage.

The helper's `store` command accepts `worker-secrets.json` through standard input and refuses to overwrite an existing Keychain item. An agent can capture the file over authenticated SSH and pipe its bytes directly to the helper, without a local plaintext copy. The helper uses [Apple's security tool stdin interface](https://github.com/apple-oss-distributions/Security/blob/main/SecurityTool/macOS/security.1), captures its output, and disables default application trust for the new item. Never put the token itself in the shell command. For example, with an existing trusted `inbox-host` SSH alias and the actual remote private path substituted:

```sh
set -o pipefail
ssh inbox-host 'cat /absolute/private/inbox/worker-secrets.json' |
  python3 node/production/scripts/keychain-worker.py store \
    --account oya-deploy --service oya-deploy-worker
```

For a Keychain-backed worker, use the helper in place of plain Docker Compose commands. Source the local worker's private `compose.env` before running either command.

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

**Optional: keep the Ledger node key in Keychain too.** If `node.env` contains only `OYA_NODE_PRIVATE_KEY`, store it in its own item and add `--node-key-service` to every `start` and `stop`:

```sh
python3 node/production/scripts/keychain-worker.py store-node-key \
  --account oya-deploy --service oya-deploy-node-key < "$OYA_LOCAL_DIR/node.env"
python3 node/production/scripts/keychain-worker.py start \
  --account oya-deploy --service oya-deploy-worker --node-key-service oya-deploy-node-key
```

`store-node-key` rejects a `node.env` with any other entry (for example `OYA_RPC_AUTHORIZATION`); keep the file-backed `node.env` in that case. At startup the helper writes a temporary mode-0600 `.keychain-runtime/node.env` beside the worker token and removes it with the token. Only after a successful Keychain start, and after keeping a protected offline backup of the key, remove the persistent `node.env`. Without `--node-key-service`, the worker keeps reading the persistent `node.env` exactly as before.

At startup, macOS may request permission or unlocking. The helper creates a mode-0600 temporary file under the private installation's `.keychain-runtime` directory, mounts it read-only, and removes the host file after the worker is healthy. Docker and the worker may retain the mounted content/in-memory token until the container is removed. `stop` stops and removes only the worker container, preserving Kubo and volumes. The overlay disables automatic worker restart; use the helper after reboot or failure. Repeated `start` on a running helper-managed worker does not reread Keychain. If migrating an already running worker, stop it first; remove any obsolete persistent token file only after verifying the Keychain copy and preserving required recovery access.

Temporary disk storage is plaintext while present, and unlinking is not secure erasure. A forced termination during startup can leave the temporary file until the next helper operation; it remains restricted to the owner. The helper serializes operations, reclaims stale runtime files after removing the old worker container, cleans up failed starts, and reports if shutdown could not be confirmed. It does not weaken Keychain controls to permit unattended restart or promise that a running consumer cannot access its secret.

On other systems, use the operator's credential manager or protected files with equivalent permissions/ACLs. Avoid credentials in command arguments, Docker environment variables, generated Compose output, or committed configuration. Generate application credentials during deployment rather than asking the operator to gather them separately. Preserve existing credentials on retries.

## Work the agent performs

1. **Discover and record.** Read applicable repository instructions and maintain an ExecPlan for deployment across hosts. Inventory the selected Docker context, daemon architecture, relevant containers/volumes, ports, and installation directories. Read only necessary configuration fields; full environment and container dumps can expose secrets. Save private resource IDs, SSH identity, release, targets, paths, and completed steps so another session can resume.
2. **Verify the release.** Download the same archive on both hosts, compare the published SHA-256 before extraction, and check the immutable image reference. Follow the [release guide](release-image.md). Use `tar -xzpf` under `umask 077` to retain readable public assets. Set the container UID/GID to match private-file ownership. The released Oya image requires Linux amd64; inspect the Docker daemon architecture and use the documented platform override on ARM. Kubo can use its native image.
3. **Provision within scope.** Recheck provider price, region capacity, existing resource labels/IDs, and any paid add-ons before creation. After a timeout, query for an existing instance before retrying. Allow public TCP 80/443, restrict SSH to the operator's administration network, and leave PostgreSQL and health ports private. Verify the SSH host key through an authenticated provider channel; do not disable host-key verification. An authenticated cloud-init path can install a generated host key whose public half is pinned locally. Protect its private material and user data.
4. **Configure both roles.** Follow the two role guides. Match the target, signer allowlist and execution identity across hosts. Replace client allowlist samples and `REPLACE_WITH_PUBLIC_NODE_ADDRESS` with approved real public addresses. Keep the node key local. Generate database credentials on the inbox host and transfer only the worker credential to the local device over authenticated SSH. The worker setting is `url`, containing the HTTPS origin. Use `databaseTls: false` only for the documented bundled private-network PostgreSQL service; a separate service needs verified TLS. Save separate private `compose.env` files for the two hosts.
5. **Preserve existing storage.** Back up an existing stopped Kubo volume before reuse. Reference it explicitly as an external volume if changing Compose projects. Never start two Kubo containers against the same repository. Preserve old keys, target identity, database volumes, and project names. Do not rerun initialization over existing secret files or use `down --volumes` to solve startup problems.
6. **Start and verify.** Check Compose without printing it, start the inbox stack, confirm database health locally, validate public HTTPS, then perform the acceptance sequence below. Keep logs sanitized. An empty public `/` or `/healthz` response is expected: the proxy exposes only the API routes.

The [local guide](run-locally.md) has the worker configuration, client commands, and mode selection. The [inbox guide](host-inbox.md) has PostgreSQL, HTTPS, capacity, pruning, migration, and backup instructions. Use them rather than independently inventing another config format. New deployments do not require rebuilding or publishing an image when the selected release already supports the feature.

## Acceptance before handoff

Use harmless test content: publication sends it to IPFS and default Ledger operation spends Sepolia gas. Establish broadcast authorization first. Record the checks in the private installation record, without credentials. If authorization or funding is missing, stop before submission and report acceptance as incomplete.

- Verify HTTPS using normal certificate validation. The public health route should be unavailable, an unauthenticated worker request rejected, and a correctly signed request from an unlisted sender rejected.
- With the local worker stopped, prepare and save an authorized envelope, submit it through the public hostname, and observe `queued`. Restart the inbox/database in a controlled way and verify that the same job remains.
- Start the worker and wait for `logged` with a verified Sepolia Ledger receipt and matching event, or `published` in explicitly selected IPFS-only mode. Follow the [receipt evidence checklist](testnet-ledger.md#controlled-live-acceptance). [Check the local Kubo pin and read the message offline](run-locally.md#check-the-local-kubo-pin). Compare the exact signed message and client signature with the submitted message.
- Submit the same saved envelope again and verify its request identity and result remain unchanged. Do not prepare a fresh request to retry uncertain work.
- Restart the selected worker and verify health and retained results. Check memory, swap, disk, container health/restarts, and logs under startup and message processing.
- Create a protected PostgreSQL dump, copy it to another device, and restore into an isolated database. Compare the restored job state with your backup-time record, as in the [bundled PostgreSQL drill](host-inbox.md#verify-a-backup-copy). Never test restoration by rolling back the live database.

A local pin does not establish that another peer can retrieve the CID. Test from an independent peer before claiming public content availability, and arrange replication if availability while the local device sleeps matters. The remote inbox can keep accepting work while the worker is offline, subject to capacity and signed job deadlines. Default client jobs expire after seven days; offline work is not retained for execution indefinitely.

## Private handoff and daily operation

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
