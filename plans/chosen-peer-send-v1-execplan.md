# Send one ordinary job to a chosen registered node

Feature ID: `chosen-peer-send-v1`. This living ExecPlan follows `PLANS.md`.

## Purpose / Big Picture

An operator sends a text file with `send RECIPIENT TEXT_FILE`, selecting the recipient by Ethereum address and signing as the node in the existing `OYA_LOCAL_DIR` installation. The command automatically uses its configured or bundled registry and manages a private recovery file. Automation imports the same function. Before sending, the helper saves the exact ordinary version-1 signed job and destination. Later status and explicit retry use only that saved file, without a key or registry lookup. Acceptance is demonstrated against a loopback inbox with real signatures, not a live service.

## Progress

- [x] 2026-12-07: Reproduced the interrupted-send question from the [range-retention plan](bounded-range-retention-v1-execplan.md#next-feature--candidate-when-capacity-permits). Two installed-node senders sent the same text to the same loopback inbox. Both exited before printing. Their files contained the same signed message but distinct signed request IDs: status worked on either file, but neither invocation supplied its filename.
- [x] 2026-12-07: Implemented `peer-outbox-named-recovery-v1`. Verified the named-file path under process interruption and concurrent use of one name.

- [x] 2026-11-17: Reproduced the subsequent CI failure on merge `79ad8d8`. Upstream changed the ordinary job lifetime, invalidating this PR’s hardcoded 24-hour test expectation. Updated the assertion to follow `signJob` and corrected lifetime wording. Head tests pass 579/579 and the current-base merge tests pass 582/582.

- [x] 2026-11-17: Corrected registry selection to read `worker.json` after review finding 4594037995. Updated the installed-node fixture and guide. All 65 focused and 579 production tests passed. Independent review passed 47 peer tests with no actionable findings.

- [x] 2026-11-15 22:34Z: Read repository guidance, inbox protocol/transport, registry reception and broader operator plan. Established base `5179b7f046e2a4c2d49579431485bb1470fc7a1b`.
- [x] 2026-11-15 22:38Z: Implemented importable sender and thin CLI with durable preparation and pinned recovery.
- [x] 2026-11-15 22:43Z: Added 17 failure-path and real CLI-to-inbox acceptance tests; passed on host and isolated image.
- [x] 2026-11-15 22:44Z: Packaged and documented the helper. Focused checks and all 469 production tests passed. Reviewed the complete change.
- [x] 2026-11-15: Independent review found no blockers and reran 54 focused tests. Full production suite independently rerun: 469 passed, zero failures or skips.
- [x] 2026-11-17: Verified publication as PR #179 at `71e64af`, its source label, and all seven original-head CI checks.
- [x] 2026-11-17: Integrated upstream `7da47ea` and reconciled the upgrade allowlist, retaining both the sender guide and gas-policy assets. All 571 production tests passed with a canonical private temporary directory.
- [x] 2026-11-17 01:04Z: Founder pemulis (ID 1646497), comment 4593668969, explicitly selected the node identity for node-to-node messages. Read local configuration, secret loading, transport, persistence and packaging patterns.
- [x] 2026-11-17 01:08Z: Implemented two-argument sending, node identity resolution and synchronized managed recovery. Both sender test files pass (25 tests), including real lost-acknowledgement CLI recovery without settings or keys.
- [x] 2026-11-17 01:13Z: Final validation passed 65 focused tests, all 579 production tests, and 25 sender tests in the built read-only/network-isolated Node 24 image. Updated operator docs, checked the complete feature and its 986-code-line budget. Independent review subsequently reran all 65 focused tests and found no actionable issues.

## Surprises & Discoveries

The registry correction passed head tests, but CI ran a newer base with a seven-day protocol default. Its hardcoded 24-hour sender assertion was swallowed by the transport error boundary and surfaced as `delivery_unknown`. Comparing expiry against an ordinary `signJob` preserves the shared-default contract without pinning an obsolete duration.

Review identified that registry reception settings live in `worker.json`, while `node.json` rejects `peers`. Replacing the simplified sender fixture with a `parseConfig`-validated node configuration reproduced failed sends. The resolver now reads the existing worker settings, with missing or malformed settings failing closed.

The existing local-worker guide already selects one installation with `OYA_LOCAL_DIR` and stores its identity in literal `node.env`; no new operator profile is required. Its `peers.registryFile` can be reused for routing, but adding that field also enables reception authorization, so the guide warns against changing it merely to choose an outgoing list. The original image omitted the public registry; the default now requires packaging that file. Managed outbox creation needs a parent-directory sync in addition to the existing file/outbox syncs, all covered by failure injection.

The follow-up image build with `--network=none` hit `EAI_AGAIN` in the dependency layer. Rebuilding with normal build networking succeeded from cached dependencies; test containers retained `--network none`.

The existing transport already bounds responses and deadlines and refuses redirects. Registry loading currently establishes membership only, so the sender must validate selected routing separately. The release bundle and Python upgrader both have explicit guide allowlists. The broader `plans/node-operator-experience-execplan.md` proposes profile-aware sending in milestone 3; this small reusable helper provides a foundation without implementing that framework.

The first image build with `--network=none` failed during the existing npm dependency layer (`EAI_AGAIN`); rebuilding without that build-time restriction succeeded using cached layers. All image execution tests then ran with `--network none` and loopback-only fixtures. Review also found that URL parsing accepts an empty userinfo marker (`https://@...`); explicit routing validation now rejects it, with a regression case.

## Decision Log

- 2026-12-07 / Oya Gardener: Offer `--save-as NAME.json` on the installed-node sender. The five-argument sender already lets a caller pick an output path, but requires a separate key file and registry. Keep the installed sender’s filenames inside its private outbox and reuse its exclusive, synchronized write. A caller who needs to distinguish two invocations can name them before either starts. Searching by text afterward cannot distinguish deliberate repeats. The filename is local, not the signed request ID; see [dialogue Q028](../docs/gardener-dialogue.md#q028).

- 2026-11-17 / Oya Gardener: Read routing settings from the existing `worker.json`, matching peer reception. Preserve node identity loading from `node.env`. Test fixtures must validate their node settings through the runtime parser so an invented configuration layout cannot mask an integration failure.

- 2026-11-17 / Oya Gardener: Use the existing `OYA_LOCAL_DIR` installation selection, `worker.json` and literal `node.env` (`OYA_NODE_PRIVATE_KEY`) for simplified sends. Do not discover installations, read Keychain, fall back to an agent key, or merge ambient credentials. Use `peers.registryFile` relative to worker settings when configured, otherwise the packaged public registry. Save each validated job under an owner-only `peer-outbox` directory before HTTP and return its recovery filename. Keep explicit low-level calls compatible. This resolves the founder’s node-identity clarification without implementing the broader profile framework.

- 2026-11-17 / Oya Gardener: Preserve the union of release allowlist entries when merging upstream. Defer automatic sender-key selection until the reviewer clarifies whether sending uses a dedicated sender identity or the installed node identity. `send-message.mjs` uses `OYA_AGENT_PRIVATE_KEY`, while local node settings use `OYA_NODE_PRIVATE_KEY` and the current Keychain helper retrieves worker tokens. These are not interchangeable defaults.

- 2026-11-15 / Oya Gardener: Follow [pemulis's PR173 request](https://github.com/oyaprotocol/oya-commitments/pull/173#issuecomment-6902056112) requesting a simple chosen-node CLI and reusable sending function. Use existing `signJob`, `validateJob` and `createInboxClient`, with unchanged independent inner signature and protocol default lifetime. No receiver-specific protocol.
- 2026-11-15 / Oya Gardener: Save a versioned local wrapper containing destination metadata and the exact v1 job, exclusively with mode 0600, syncing file and parent before HTTP. Metadata is routing input, not signed identity evidence. Retry/status never consult a newer registry.
- 2026-11-15 / Oya Gardener: Use an explicit registry path, address, key file, text file and fresh output file. No inferred destination, implicit fetch, scheduler, automatic retry or replacement request. Only HTTPS off-host; permit HTTP loopback for acceptance.

## Outcomes & Retrospective

With `--save-as`, two senders could exit after admission without printing a byte. After removing the fixture key and settings, one status query on a preselected filename returned its original queued job. Both signed files were unchanged and the inbox saw no new submission. Two simultaneous sends using one filename produced one submission. Node 24.22.3 passed all 725 production tests, including the recovery tests in `test/peer-send-local.test.mjs` under `node/production`.

The registry-source correction now exercises a schema-valid node configuration alongside the existing worker registry settings. All 579 production tests pass. Validation uses canonical private `TMPDIR` as described below. This correction was tested on the host; image execution results below are from the earlier implementation.

The founder-requested two-argument workflow is implemented. It uses the explicitly selected installation’s node identity, configured or packaged registry, and managed recovery files. Both signatures use the node account; runtime permissions and signing authority are preserved. The low-level API and five-argument form remain compatible. Live service publication remains untested.

The upstream integration previously passed 571 tests. This follow-up passed all 579 production tests with canonical private `TMPDIR`, avoiding the known macOS `/var` symlink permission-test failure without weakening restrictions. All 25 sender tests also passed in a read-only Linux arm64 Node 24 image with external networking disabled.

The CLI and importable API work end to end against the ordinary inbox HTTP handler with real signatures and an in-memory store. Restarted CLI processes recover the original request after key/registry removal. Lost acknowledgement, stalled headers/body, redirects, malformed responses, forged signatures, bounded short reads, partial writes and both file/directory sync failure have regressions. The guide ships in release bundles and passes the strict upgrade verifier. No new dependencies or protocol changes were needed.

Validation completed with host Node v26.12.1 and container Node v24.21.0. This demonstrates admission/recovery, not PostgreSQL durability, IPFS availability or onchain logging. The local image is Linux arm64; this task did not validate a release amd64 image or publish assets. No real-peer sends or deployments occurred.

The broader operator-profile adapter below remains an informational future candidate, not an approval gate or an outstanding requirement for this CLI.

## Context and Orientation

All implementation lives under `node/production`. `src/inbox/protocol.mjs` signs a message independently, then signs the job containing target (receiver's queue name), random request ID and expiry. `src/inbox/http.mjs` supplies client and server. `src/peers/config.mjs` supplies bounded regular-file reads. The registry is an array of `{nodeAddress,url,target}` records; `url` ends exactly in `/v1/jobs`. Authorization is still decided independently by receiver inbox and worker. A remote admission response is not proof of storage or a Ledger log.

## Plan of Work

The founder follow-up adds `src/peers/local.mjs` to resolve only the selected installation, bound and validate its secret file, and create/sync a private outbox. `src/secrets.mjs` exposes its existing literal parser for this bounded reader without changing runtime secret loading. `sendFromNode` shares preparation and persistence with `sendToPeer`; the CLI dispatches the two-argument form to it. `test/peer-send-local.test.mjs` covers identity isolation, permissions, missing/ambiguous inputs, all three sync boundaries, concurrent independent requests and restarted CLI recovery. The Dockerfile includes the bundled registry.

Original implementation milestones:

First add `src/peers/send.mjs` for selection, preparation, persistence, submission and recovery, plus `src/peers/client.mjs` for positional CLI commands and sanitized JSON output. Validate all inputs before persistence or HTTP. Classify valid remote states separately from unknown delivery, HTTP failure and local invalid input.

Then add `test/peer-send.test.mjs` covering validation, durability, exact retries, expiry and sanitized failures. Run the actual CLI asynchronously against `createInboxServer` with an in-memory fixture store, real disposable signatures and loopback networking only. Finally add `peers/send.md`, link it from task guides, include modules in `.dockerignore`, and include the guide in release and upgrade allowlists and packaging assertions.

## Concrete Steps

From the repository root, install locked production dependencies if absent with `npm --prefix node/production ci --ignore-scripts --no-audit --no-fund`. Set `TMPDIR` to an existing canonical private scratch directory (`export TMPDIR="$(cd "$TMPDIR" && pwd -P)"` when it is already selected). Run:

    node --test node/production/test/peer-send.test.mjs node/production/test/peer-send-local.test.mjs
    node --test node/production/test/peer-send.test.mjs node/production/test/peer-send-local.test.mjs node/production/test/secrets.test.mjs node/production/test/inbox-client.test.mjs node/production/test/peer-receive.test.mjs node/production/test/publish-image.test.mjs
    npm --prefix node/production test
    node node/production/src/peers/client.mjs --help
    git diff --check

The original implementation passed sender 17/17, related client/reception/packaging 37/37 and production 469/469. The founder follow-up passes sender 25/25, combined sender/secrets/inbox/reception/packaging 65/65 and production 579/579; CLI help and whitespace checks also pass. For the successful image validation, run from the repository root:

    docker build --pull=false -t oya-pr179-node-send:local node/production
    docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges --entrypoint node oya-pr179-node-send:local /app/src/peers/client.mjs --help
    docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges \
      --tmpfs /tmp:rw,nosuid,nodev,mode=1777 \
      --mount "type=bind,src=$PWD/node/production/test/peer-send.test.mjs,dst=/app/test/peer-send.test.mjs,readonly" \
      --mount "type=bind,src=$PWD/node/production/test/peer-send-local.test.mjs,dst=/app/test/peer-send-local.test.mjs,readonly" \
      --entrypoint node oya-pr179-node-send:local --test /app/test/peer-send.test.mjs /app/test/peer-send-local.test.mjs

The real image build and packaged CLI help passed. All 25 sender tests passed inside the follow-up image with networking disabled except container loopback. The timeout regression asserts the production 10-second setting while shortening its test timer to 100 milliseconds. Release tests use fake Docker and disposable local Git repositories; they must never invoke real publication.

## Validation and Acceptance

A new send must save an owner-only exact job before one POST; the fixture observes the file before admission. The real CLI returns queued admission, and a restarted CLI can query or retry with unchanged ID/signatures after key and registry removal. Invalid/duplicate/missing addresses, URL credentials/paths/query/fragment, malformed targets, bad signatures, invalid/oversized text or saved files, existing output and filesystem failure must cause no network effects. Test disconnect after admission, malformed/oversized replies, redirects, HTTP rejection and expired retry while status remains queryable. Output must omit text, signatures, keys, raw errors and response bodies. Full production tests and bundle assertions must pass, with image limitations stated honestly.

## Idempotence and Recovery

Managed sends save under `OYA_LOCAL_DIR/peer-outbox`. For recovery without stdout, select a unique `--save-as NAME.json` before sending. Query that file with `status` even if the signing key and registry are no longer available. A filename collision is a local refusal, not an acknowledgement of an earlier job. Explicit low-level output filenames must be fresh. A write/sync failure leaves its artifact for inspection and sends nothing. Never overwrite a saved request. Status can inspect expired jobs; retry cannot extend expiry. After an uncertain send, retain the saved file and query status, then explicitly choose whether to retry the same job. Missing status does not prove non-publication. Signed jobs can be reused across authorized receivers sharing a target; no cross-node deduplication is promised. Protect local metadata from modification with a private parent directory.

## Artifacts and Notes

Against the merge base `7da47ea4ce1b9677f8e9e7183a6c66056186fc10` with current upstream `17f7a152dfdedcb068fab84d55fbdf92859b18bf`, the complete feature including the new implementation and tests measures 990 additions plus 5 deletions, or 995 code lines, below the 3,000-line budget. The complete PR diff including documentation is 1,252 added/deleted lines. Validation uses disposable keys and saved requests outside the checkout. Deployment and real-peer/onchain sends require separate authorization.

## Next feature — candidate when capacity permits

The daily Mycelium restart experiment (`mycelium-daily-node-report-v1`) belongs to the [production plan](../node/production/mycelium-testnet-execplan.md). Choosing a recovery filename does not schedule or retry a send.

Earlier candidate: `operator-profile-peer-send-v1`. Reuse `sendToPeer` through the operator profile CLI described in `node-operator-experience-execplan.md`, reducing repeated path arguments while retaining an explicit recipient. Deliver a profile-to-sender adapter and saved-job retry/status commands in the planned operator interface. Acceptance requires the same ordinary signed job and pinned destination, protected output before HTTP, and recovery after credentials or registry inputs become unavailable.

Affected components are the planned operator CLI/profile loader, `src/peers/send.mjs`, and their tests and guides. Estimated budget is 600–1,200 added/deleted code lines. Dependencies are the broader plan's JavaScript migration/parity milestone and the reviewed sender API. Reassess ownership and readiness before selection. Tests should exercise role-aware profile validation, credential resolution, exact retries, rejected destination changes and unknown delivery. Preserve explicit send intent and saved evidence. The adapter must not imply that an endpoint response proves onchain logging.

## Interfaces and Dependencies

`sendToPeer({registryFile,nodeAddress,keyFile,textFile,outputFile}, {transport})` creates and submits once. `retryPeerJob(savedFile, {transport})` and `peerJobStatus(savedFile, {transport})` read the persisted destination/job only. The optional Fetch-compatible transport supports local deterministic tests. Public functions sanitize local validation failures and remote outcomes. New API: `sendFromNode(nodeAddress, textFile, {env, transport})`, where `env` defaults to `process.env`. Its result includes `savedFile`. The node resolver uses `OYA_LOCAL_DIR/worker.json` and `node.env` only, ignoring ambient keys and worker tokens. CLI: `send RECIPIENT TEXT_FILE`, compatibility form `send REGISTRY_FILE NODE_ADDRESS KEY_FILE TEXT_FILE OUTPUT_FILE`, `retry SAVED_FILE`, `status SAVED_FILE`, `--help`. Exit 0 means recognized admission/state except failed/expired execution, 1 means remote/unknown/failed/expired outcome and 2 means local input/persistence failure. These commands require production dependencies (or the matching built image); no new dependencies are planned.
