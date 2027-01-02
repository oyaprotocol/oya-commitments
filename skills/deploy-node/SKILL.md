---
name: deploy-node
description: Deploy, verify, resume, or operate a local Oya node with a separately hosted PostgreSQL inbox. Use when an operator asks an agent to set up IPFS-only or full Ledger execution, provision inbox hosting, connect an existing installation, or produce a deployment handoff using secure credential references.
---

# Deploy an Oya node

Read the root `AGENTS.md`, applicable area instructions, and `PLANS.md`. Use a living ExecPlan for deployment across hosts. Read [Deploy with an agent](../../node/production/deploy-with-agent.md), [Run locally](../../node/production/run-locally.md), [Host the inbox](../../node/production/host-inbox.md), and the [release guide](../../node/production/release-image.md) before acting.

## Establish the scope

Use the operator's existing choices and authorization. Determine the execution mode, selected local installation, host or provider, budget, DNS hostname, and credential references. For a new installation, default to the [deployed Sepolia Ledger](../../node/production/README.md#deployed-sepolia-ledger): verify authorized signed messages, publish to IPFS, then log CIDs onchain. Honor explicit IPFS-only choices and preserve existing installations and saved identities. Ask only for missing access or decisions outside established scope; do not repeatedly request permission for authorized provisioning and routine setup. Never treat possession of a provider token or a default RPC/contract as spending authorization. Ledger mode needs approved RPC access, a separate dedicated node signer funded with Sepolia ETH, and explicit broadcast scope in addition to the client's signing key, allowlist, and Kubo.

For full public testnet participation, recommend [receiving Mycelium checks](../../node/production/peers/README.md#identify-mycelium-senders). Show the operator the designated addresses from the selected release. Explain that they can submit ordinary publication jobs and spend the receiver’s gas in Ledger mode. Add only explicitly approved addresses to `allowedSigners` in both `inbox.json` and the worker’s `node.json`. Preserve existing grants. Receiving checks does not require registry-wide authorization or daily sending.

For a designated Mycelium sender, use the matching hosted inbox reader by default. Keep a chosen custom reader and its separate credentials. Review [reader selection and verification](../../node/production/peers/README.md#verify-the-mycelium-reader) before upgrading. Verify a known public remote CID from the worker after setup or upgrade and record the selected reader and result privately. Do not expose the Kubo API or send a new signal for this check.

## Protect and preserve state

- Keep an installation journal outside Git, with private directory permissions, resource IDs, completed stages, and credential references. Record created paid resources immediately. Inspect existing resources after an interrupted request before creating duplicates.
- Inspect only selected configuration fields, containers, volumes, and directories. Preserve keys, targets, project names, and old installations. Back up a stopped IPFS repository before reuse; only one Kubo process may own it.
- Capture Keychain retrieval inside a subprocess/program; never expose its stdout to the model or terminal. Keep provider tokens in memory for requests, and redact authorization headers, credential URLs, and exception details. Do not print or commit secrets.
- Explain runtime storage accurately: current images read protected files mounted read-only. Those files are not Keychain-protected, and the running consumer can read them. For macOS Keychain-backed worker startup, use the human guide's `keychain-worker.py` helper and overlay. It removes the temporary host file after startup and disables automatic worker restart; other signing/SSH keys retain their existing storage. Do not silently weaken access controls to allow unattended startup.
- Generate application credentials only for a new installation, with exclusive writes and mode 0600 in mode-0700 directories. Keep signing keys local and database credentials remote. Transfer the worker token using authenticated SSH. Verify host identity through a trusted channel.

## Deploy and test

Follow the human guides' existing commands and schemas. Use matching, checksum-verified release assets and an immutable image digest on both hosts. Preserve archive permissions with `tar -xzpf`, match private-file ownership to the container user, and inspect the Docker daemon architecture before choosing a platform override. Keep local and remote Compose environments separate.

Use the matching image and bundle from the [current release](../../node/production/release-image.md#published-deployment-release) for the Sepolia defaults. Use an operator-approved Sepolia RPC. Another chain needs explicit contract/RPC settings. Match inbox execution to the worker and replace sample client allowlists. The inbox template's `REPLACE_WITH_PUBLIC_NODE_ADDRESS` must be replaced with the dedicated node's actual public address. Keep the node key local, not on the inbox host. Preserve existing targets; reconcile pending work and create a new target for a deliberate execution-identity change.

For new hosting, verify current price, capacity, and scope before creation; avoid unrequested paid add-ons. Configure public HTTPS, restricted administration, and private database/health ports. Save a resumable record before starting the stack. Do not bypass TLS or SSH verification to make checks pass.

Complete the human guide's acceptance sequence: public TLS, private health route, unauthorized request rejection, offline submission, database/inbox restart persistence, publication after worker startup, verified Ledger receipt/event in default mode, [local pin and offline signed-content checks](../../node/production/run-locally.md#check-the-local-kubo-pin), idempotent resubmission, worker restart, resource measurements, and restoration of an independent backup into an isolated database. Test real-chain results only within authorized scope. If broadcast authorization or funding is missing, stop before submission and report Ledger acceptance as incomplete. Distinguish local IPFS retrieval from independent peer availability.

If a check fails, preserve state, capture redacted diagnostics, and fix the identified problem. Do not delete volumes, erase queue records, regenerate identities, or create another transaction to hide uncertain work. Stop workers and reconcile transactions before any database rollback. A different image cannot automatically reverse a schema migration.

## Upgrade an existing installation

For the v0.7.0 transition to hosted publication, use [the two-host migration](../../node/production/upgrade-node.md#migrate-to-hosted-publication) instead of ordinary apply. Stage both roles. Reconcile historical CIDs and obtain approval for public hosting. Verify the hosted copies and existing inbox state before resuming a worker. Complete any mode switch separately.

An ordinary upgrade preserves the current mode. An [explicit upgrade and switch request](../../node/production/deploy-with-agent.md#upgrade-and-switch-to-sepolia) authorizes the IPFS-only to Sepolia switch on both hosts. Carry it through without asking for a second mode approval. Use the operator's existing authorization, including any RPC, gas, sender and test permissions in that same instruction. Ask only for missing access, inputs or scope. Check which senders may spend gas before enabling Ledger processing.

Follow [Verified release upgrades](../../node/production/upgrade-node.md) with `node/production/scripts/upgrade-node.py` from a trusted checkout or bundle. Resolve the current stable tag once and use that exact tag for preview and apply on both hosts. Preview both roles, check compatibility, quiesce every worker, then upgrade and verify the inbox before applying the worker upgrade. Verify actual shutdown and readiness across hosts. Use the existing Keychain lifecycle when configured. The helper preserves execution identity, private overrides and volumes, and checks a PostgreSQL dump before replacing the inbox. Plan separately for unsupported topologies, external databases and schema migrations. Verify the exact image, health, retained jobs, checkpoints and content.

For a requested switch, follow [Switch from IPFS-only to Sepolia](../../node/production/upgrade-node.md#switch-from-ipfs-only-to-sepolia) in the same operation. Drain the old target, preserve its records and configure an unused target on both hosts. Keep the signer local. Use the versioned [two-host checks](../../node/production/upgrade-node.md#check-and-switch-both-hosts) with `switch-to-sepolia.py` for supported installations. Check both recovery journals before switching. Reconcile any active attempt before retrying. Preview before apply, use the existing worker startup procedure and check status. Verify one running worker, the matching inbox and delivery within scope. Keep recovery records. Never restore an old database or replace an unresolved transaction automatically after failure.

## Finish the handoff

Leave private commands for monitoring, submitting messages, restarting, backing up, and recovering. State whether backups and pruning are actually scheduled, the latest verified backup, sleep/offline behavior, provider cost, and remaining limitations. Retain credential references rather than values in the record. Update the ExecPlan with evidence and unresolved checks.

Keep public documentation provider-portable and free of operator-specific hosts, addresses, paths, or resource IDs. If changing the workflow, update human guides, this skill, relevant entry points, and release packaging together. Run focused validation and review the full proposed change under the repository's Before Human Review rules. Report incomplete deployment or verification honestly; do not call a running container a validated installation.
