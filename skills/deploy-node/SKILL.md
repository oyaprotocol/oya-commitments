---
name: deploy-node
description: Deploy, verify, resume, or operate a local Oya node with a separately hosted PostgreSQL inbox. Use when an operator asks an agent to set up IPFS-only or full Ledger execution, provision inbox hosting, connect an existing installation, or produce a deployment handoff using secure credential references.
---

# Deploy an Oya node

**[Agent-first](../../node/production/deploy-with-agent.md#task-to-give-your-agent)** gives the operator a prompt. **[Human-first](../../node/production/run-locally.md)** walks through the commands. Before acting, read the [technical reference](../../node/production/deploy-with-agent.md#technical-reference-for-coding-agents), [worker](../../node/production/run-locally.md), [inbox](../../node/production/host-inbox.md) and [release](../../node/production/release-image.md) guides.

- **Extracted release** — Work from the folder containing `node/production/image.txt` and `skills/`. Use the release identified in its root README, the pinned image and the included instructions on both hosts. Keep a private plan outside the bundle with the scope, decisions, progress, verification results, recovery steps and remaining work for each host. A repository checkout is unnecessary.
- **Repository checkout** — Read the root `AGENTS.md`, applicable area instructions and `PLANS.md`. Maintain a living ExecPlan for deployment across hosts. Honor the operator's selected release or resolve the current release once for a new installation.

## Establish the scope

Explain the two modes, ongoing hosting costs and which data becomes public. Confirm authorization for provisioning, costs, signing key generation and test publication to IPFS in either mode. Respect a plan-only request. Keep unapproved actions pending and continue with authorized work.

Use the operator's existing choices and authorization. Determine the execution mode, selected local installation, host or provider, budget, DNS hostname, and credential references. For a new installation, default to the [deployed Sepolia Ledger](../../node/production/README.md#deployed-sepolia-ledger): verify authorized signed messages, publish to IPFS, then log CIDs onchain. Honor explicit IPFS-only choices and preserve existing installations and saved identities. Ask only for missing access or decisions outside established scope; do not repeatedly request permission for authorized provisioning and routine setup. Never treat possession of a provider token or a default RPC/contract as spending authorization. Ledger mode needs approved RPC access, a separate dedicated node signer funded with Sepolia ETH, and explicit broadcast scope in addition to the client's signing key, allowlist, and Kubo.

## Protect and preserve state

- Keep an installation journal outside Git, with private directory permissions, resource IDs, completed stages, and credential references. Record created paid resources immediately. Inspect existing resources after an interrupted request before creating duplicates.
- Inspect only selected configuration fields, containers, volumes, and directories. Preserve keys, targets, project names, and old installations. Back up a stopped IPFS repository before reuse; only one Kubo process may own it.
- Capture Keychain retrieval inside a subprocess/program; never expose its stdout to the model or terminal. Keep provider tokens in memory for requests, and redact authorization headers, credential URLs, and exception details. Do not print or commit secrets.
- Explain runtime storage accurately: current images read protected files mounted read-only. Those files are not Keychain-protected, and the running consumer can read them. For macOS Keychain-backed worker startup, use the human guide's `keychain-worker.py` helper and overlay. It removes the temporary host file after startup and disables automatic worker restart; other signing/SSH keys retain their existing storage. Do not silently weaken access controls to allow unattended startup.
- Generate application credentials only for a new installation, with exclusive writes and mode 0600 in mode-0700 directories. Keep signing keys local and database credentials remote. Transfer the worker token using authenticated SSH. Verify host identity through a trusted channel.

## Deploy and test

Follow the human guides' existing commands and schemas. Use matching, checksum-verified release assets and an immutable image digest on both hosts. Preserve archive permissions with `tar -xzpf`, match private-file ownership to the container user, and inspect the Docker daemon architecture before choosing a platform override. Keep local and remote Compose environments separate.

Reuse the verified folder if present. On the other host, verify the same archive before extraction. Follow the [release instructions](../../node/production/release-image.md#published-deployment-release) for the selected version. Match execution modes and approved sender addresses on both hosts. Preserve existing targets. Reconcile pending work before creating a new target for a deliberate execution-identity change.

For Ledger mode use an operator-approved Sepolia RPC, confirm funding and replace `REPLACE_WITH_PUBLIC_NODE_ADDRESS` with the dedicated node's public address. Keep the private key local. Older `node-v0.3.1` assets require explicit mode, chain, contract and RPC settings. Another chain needs explicit contract and RPC settings. For IPFS-only, follow the `ipfs` configuration in both guides and omit Ledger settings.

For new hosting, verify current price, capacity, and scope before creation; avoid unrequested paid add-ons. Configure public HTTPS, restricted administration, and private database/health ports. Save a resumable record before starting the stack. Do not bypass TLS or SSH verification to make checks pass.

Complete the human guide's acceptance sequence: public TLS, private health route, unauthorized request rejection, offline submission, database/inbox restart persistence, publication after worker startup, verified Ledger receipt/event in default mode, exact signed-content retrieval, idempotent resubmission, worker restart, resource measurements, and restoration of an independent backup into an isolated database. Test real-chain results only within authorized scope. If broadcast authorization or funding is missing, stop before submission and report Ledger acceptance as incomplete. Distinguish local IPFS retrieval from independent peer availability.

If a check fails, preserve state, capture redacted diagnostics, and fix the identified problem. Do not delete volumes, erase queue records, regenerate identities, or create another transaction to hide uncertain work. Stop workers and reconcile transactions before any database rollback. A different image cannot automatically reverse a schema migration.

## Upgrade an existing installation

Follow [Verified release upgrades](../../node/production/upgrade-node.md) and use `node/production/scripts/upgrade-node.py` from a trusted reviewed checkout or a bundle that includes it. The already-published v0.4.0 bundle predates this helper. Preview both roles, review compatibility, preserve existing execution mode/identities and private overrides, then quiesce every worker before applying the inbox upgrade. The coordinator must verify remote worker shutdown and inbox readiness; CLI acknowledgements do not discover other hosts. The helper replaces only the application service, retains dependencies/volumes and recovery records, and checks a bundled PostgreSQL dump before inbox replacement. Use existing Keychain references and helper lifecycle for Keychain workers. Unsupported topology, external databases and migrations require separate planning. Never restore an old database or replace an unresolved transaction automatically after failure. Verify exact image, health, retained job/checkpoint state and content before reporting success.

## Finish the handoff

Leave private commands for monitoring, submitting messages, restarting, backing up, and recovering. State whether backups and pruning are actually scheduled, the latest verified backup, sleep/offline behavior, provider cost, and remaining limitations. Retain credential references rather than values in the record. Update the deployment plan with evidence and unresolved checks.

Report incomplete verification explicitly. A running container alone does not establish delivery.

For repository changes, keep public documentation provider-portable and free of operator-specific hosts, addresses, paths, or resource IDs. If changing the workflow, update human guides, this skill, relevant entry points, and release packaging together. Run focused validation and review the full proposed change under the repository's Before Human Review rules.
