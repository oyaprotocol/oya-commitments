# Replicate logged Oya messages between Kubo nodes

This ExecPlan is a living document. Maintain it according to [PLANS.md](../PLANS.md). The proposed first release is an opt-in Sepolia pilot.

## Purpose / Big Picture

A publisher should be able to go offline after another node has copied its message. A reader with the Ledger record and the pilot peer directory should still be able to retrieve the exact signed bytes by their original IPFS content identifier (CID). The directory lists peers to try, not which messages they hold.

Consider three nodes with separate disks. A publishes a message and logs its CID once. B discovers the event, fetches the message from A, verifies it and pins it in B's Kubo repository. A goes offline. C starts with an empty repository and retrieves the same bytes from B. The Ledger still has one event. This is the release acceptance test.

Kubo is the IPFS daemon. [Peering](https://docs.ipfs.tech/how-to/peering-with-content-providers/) keeps a connection available, Bitswap transfers requested blocks, and a [pin](https://docs.ipfs.tech/how-to/pin-files/) tells the local daemon to retain a block across garbage collection. Oya decides **which CIDs to request and keep**. Each participating operator controls their own disk and peer connections.

## Progress

- [x] 2026-12-22 02:55Z — Inspected the production worker, registry, Ledger discovery, retention, verification and Kubo packaging on `75c927c`.
- [x] 2026-12-22 02:57Z — Ran the existing focused tests and checked the Kubo CLI's peering behavior.
- [x] 2026-12-22 03:00Z — Prepared five proposed implementation milestones and their acceptance tests for review.
- [x] 2026-12-26 23:53Z — Confirmed the worker image and reran the baseline on `d7e218b9` (141 passing).
- [x] 2026-12-26 23:59Z — M1 (`kubo-cold-reader-replication-v1`): fresh C retrieved the signed bytes from restarted B after A stopped. The unpinned control failed as expected.
- [x] 2026-12-27 01:04Z — Added M1 to Docker CI. The local transfer and production suite passed. Injected miss wording changes produced a fixed diagnostic without exposing stderr.
- [x] 2026-12-27 02:23Z — Check for cancellation before interpreting a failed block lookup. Injected SIGINT and SIGTERM now report interruption instead of a bad miss. The Docker transfer passed.
- [x] 2026-12-29 23:37Z — M2: the packaged replica restored approved connections after restart using disposable settings. Keep operator settings for a separately approved pilot check.
    - [x] 2026-12-27 00:47Z — M2 module (`kubo-approved-peering-v1`): passed validation, outbound transfer and restart with an operator peer in isolation.
    - [x] 2026-12-27 22:40Z — Added the hosted publication store for new signed inbox jobs. Verified a retry and cold retrieval with isolated Kubo repositories.
    - [x] 2026-12-27 22:56Z — The packaged test started named services and omitted the hosted peer. Start it on an isolated network and verify its recursive pin in every scenario. `npm --prefix node/production run test:inbox:docker` passed locally.
    - [x] 2026-12-28 00:25Z — Resumed an interrupted job against a saved CID and documented when operators must stop migration.
    - [x] 2026-12-28 20:56Z — Isolated home Kubo and verified hosted report publication through the packaged proxy. Keep release work gated on M5.
    - [x] 2026-12-29 23:20Z — Simulated a change of Kubo during a peering pass. The watcher stopped before the next add and withheld both counts.
    - [ ] Recheck in the packaged service with operator settings in M5.
- [x] 2026-12-29 18:49Z — M3: discover eligible events and durably record work and gaps.
    - [x] 2026-12-27 01:35Z — Reproduced a two-block discovery failure when each half succeeds.
    - [x] 2026-12-27 01:44Z — M3 scanner (`kubo-finalized-scan-v1`) passed the page, restart and failure tests. Forced exits before and after commit preserved the expected cursor.
    - [x] 2026-12-28 21:56Z — Integrated M2. All 817 production tests passed on Node 26.12.1, including recovery of the pending position and cursor after rejecting both the home identity and a narrower publisher set.
    - [x] 2026-12-29 18:49Z — Check each event separately. Report unresolved positions through `retentionStatus()`.
- [x] 2026-12-29 18:49Z — M4: verify, pin, audit and repair signed messages under a storage budget.
    - [x] 2026-12-27 20:38Z — Checked the difference between a local block and a pin on Kubo 0.43.0. The 223 baseline tests passed.
    - [x] 2026-12-27 20:47Z — M4 transfer (`kubo-verified-replica-v1`): verified one event, recovered a lost pin reply and repaired a removed copy in an isolated fixture.
    - [x] 2026-12-28 23:04Z — M4 transfer: tested indirect pin recovery and size-only capacity checks with Kubo 0.43.2.
    - [x] 2026-12-29 00:04Z — Integrated the M3 scanner with the M4 branch. All 825 production tests passed on Node 26.12.1.
    - [x] 2026-12-29 18:49Z — Connected the M3 journal to the merged transfer module from #351. Tested upgrade, restart, capacity and daily repair.
    - [x] 2026-12-29 19:14Z — M4: verified first setup can retry after an invalid byte limit.
- [x] 2026-12-29 23:37Z — M5: packaged and tested the opt-in replica service locally.
    - [x] 2026-12-29 19:45Z — The prototype ran in the node image, recovered after replacing B with A offline and served the signed signal to a fresh reader.
    - [x] 2026-12-29 19:45Z — Corrected invalid first-run settings and retried on the original path without clearing state.
    - [x] 2026-12-29 20:42Z — Distinguished a normal stop at the event limit from loss or replacement of the local Kubo peer during that pause.
    - [x] 2026-12-29 21:40Z — Tested three simultaneous storage waits and checked the resulting pins offline.
    - [x] 2026-12-29 22:42Z — Retested the packaged replica with the peer identity correction and a private checkout.
    - [x] 2026-12-29 23:37Z — Repeated recovery on the merged journal (#358), including a kill on each side of the pin write.
- [ ] Before a live pilot, review the registry, settings, storage and public routes with participating operators. Release and deployment require separate approval.

## Surprises & Discoveries

- A build from a private checkout succeeded, but the non-root replica reported `MODULE_NOT_FOUND`. Reading the entry point returned `EACCES`. I changed only the Dockerfile in a local comparison. With readable public sources, `status` reached the journal check.

- `caught_up` and zero confirmed losses coexisted with only one of four messages pinned. The oldest event waiting for bytes hid two later waits from `oldest` alone.
- With peering disabled, the stopped snapshot showed only `event_limit` after either a clean stop or a failed Kubo identity check. A larger journal cannot fix a connection to the wrong peer.
- Validating the byte budget before creating SQLite still left the prototype's empty state directory. The corrected `init` then failed because the directory existed. The store now validates settings before reserving either path.

- `block_missing` could mean either a missing Ledger header or an offline Kubo miss. A failed Ledger lookup now reports `ledger_block_missing` and preserves the last confirmed local gap.
- A page exceeding the event limit could hide one transaction at two block heights. Check the full bounded reply against itself and saved history before reporting a capacity wait.
- A single-CID lookup on Kubo 0.43.2 returned `indirect through <parent CID>` for a raw file wrapped in a pinned directory. An offline pin of the file changed the result to `recursive`.
- During backfill the finalized head can retreat while remaining far ahead of the scan. A fixture moved the head from 2,000 to 1,999 with the scan only at 1,026. The journal remembers both heights and hashes.

- [Range retention](../node/production/src/retain-range.mjs) writes verified files to an archive. A saved file and a successful Kubo read can both exist without a pin on the source CID. The [retrieval receipt](../node/production/src/retrieval-attestation.mjs) pins its own separate receipt.
- A raw block in the local cache returned its bytes offline but `pin/ls` returned HTTP 500. Kubo 0.43.0 includes the exact missing CID in that error. Treat other errors as uncertainty, not permission to write.
- `ipfs swarm peering --help` says runtime changes disappear when Kubo restarts. A one-time connection during installation would quietly lose peers.
- Kubo 0.43 listed a pin unrelated to either test message even after empty initialization. Check the specific CID. An online request for a missing block timed out. The garbage collector named the removed CID and an offline read on B confirmed its absence. A timeout alone would not distinguish removal from a broken connection.
- Kubo 0.43 returned `Peers: null` for an empty swarm and `Peers: []` for an empty peering list. B listed the new peer before it connected. A successful add alone would have reported recovery too early.
- With two isolated Kubo 0.43.2 repositories, I pinned a signed test message only in the first and passed its CID to `processWork` as an existing IPFS checkpoint. The worker returned `published` without calling `save` or `fetch`. An offline block read in the second repository failed. Check the destination directly before retiring the source.
- A replica could retrieve an unrelated block from a directly connected home peer by CID. A fresh hosted volume alone cannot prevent this. Reports needed a separate path because the inbox cannot reconstruct their contents from a job.

## Decision Log

- 2026-12-29, Oya Gardener — Wait for Compose to confirm the fixture listener is up. A line in its log does not show that the process still accepts connections. Check the identity of the peer that timed out as well as the bytes from the next peer.

- 2026-12-29, Oya Gardener — Explain the existing retention counts together. A single “full” indicator would conflate disk space, unreadable statistics and the operator’s byte limit.
- 2026-12-29, Oya Gardener — Keep `reason` for the scan and `error` for the writer. Preserve both observations without including the peer ID or RPC reply in status.
- 2026-12-29, Oya Gardener — Reserve a new directory exclusively for `init`. Neither `once` nor `run` may silently create a replacement journal on an empty volume. Preserve any interrupted setup for inspection.

- 2026-12-29, Oya Gardener — Commit the reservation before pinning. After interruption, check the pin and bytes offline first. Repeating the download would waste bandwidth and could obscure which data survived.
- 2026-12-29, Oya Gardener — Save whose turn comes next among new events, retries, audits and storage waits. Raising the limit must not put every deferred message ahead of a due repair.
- 2026-12-22, Codex — Use the existing Ledger as the index and public IPFS for transfer. Every opt-in node can replicate, including nodes without the Mycelium sender role. Readers need no account, signing key, paid pinning service or additional Ledger write.
- 2026-12-22, Codex — Start with bounded, ordinary signed messages logged by registered publishers. The Ledger accepts arbitrary strings and has no fee gate. This is a local testnet policy. [Q022](../docs/gardener-dialogue.md#q022) and [Q033](../docs/gardener-dialogue.md#q033) describe future fee and availability requirements. Neither is settled protocol policy.
- 2026-12-22, Codex — Scan finalized history from an explicit start block and show gaps separately. This favors recoverable history over immediate copying. Publishers must keep serving through finalization and transfer. [Q024](../docs/gardener-dialogue.md#q024) motivates full backfill and [Q030](../docs/gardener-dialogue.md#q030) motivates making omissions visible.
- 2026-12-22, Codex — Run a separate process in the existing node image. It shares the local Kubo API and has its own storage. Replication failures must leave inbox polling, signing, publication and Mycelium scheduling operational.
- 2026-12-26, Oya Gardener — Put both messages on the same replica. Verify both offline after restart, before collection. This makes a missing control meaningful. Check cold reads with the serving peer already connected so an accidental online fetch would fail the test.
- 2026-12-27, Oya Gardener — Run M1 in `docker-node` so worker image updates exercise the transfer path. Print only fixture-defined failures because assertion diffs and command errors can contain peer identities.
- 2026-12-27, Oya Gardener — Reconcile by peer ID, without replacing routes for IDs already present. This protects operator settings. Validate the snapshot in the replication module so the standalone directory helper stays dependency-free.
- 2026-12-27, Oya Gardener — Check eligibility for each event before any Kubo request. A client can sign a message that two different nodes publish. Only the Ledger event identifies the publisher. Ask Kubo to pin offline so collection between verification and pinning cannot trigger another download.
- 2026-12-27, Oya Gardener — Use the authenticated worker CID checkpoint as the publication boundary for the hosted copy. The inbox already has the signed job. It can reproduce exactly the approved bytes without giving the cloud a link to the general-purpose local repository. A separate home-side publication link remains open.
- 2026-12-27, Oya Gardener — Keep the log position, not a claimed CID or an authorization decision, as pending work. Even two logs of the same CID can have different eligible publishers. M4 needs the receipt for each.
- 2026-12-28, Oya Gardener — Keep home Kubo offline. Send approved reports through an authenticated route with a separate body limit. The general proxy limit is too small for a 128 KiB frozen day. Refresh unsigned CID checkpoints but keep signed recovery independent of hosted availability.

- 2026-12-28, Oya Gardener — Request `repo/stat?size-only=true` before downloading. The isolated Kubo API returned the same `RepoSize` and `StorageMax` without the object count.
- 2026-12-29, Oya Gardener — Audit the hosted peer directly. Home and hosted pins can diverge after publication, so a local read at home cannot establish hosted retention.
- 2026-12-29, Oya Gardener — Report download pauses separately from refused reservations. Inbox pins can fill the shared repository even when the replica has budget left.

- 2026-12-29, Oya Gardener — Validate the byte limit before creating the journal. Rolling back the schema left an empty file that blocked the next setup attempt.

## Outcomes & Retrospective

M5 (`kubo-replica-service-v1`): all 856 production tests passed on Node 24.24.0 with the merged journal. In two separate image tests I stopped the writer with SIGKILL just before forwarding a pin and just after Kubo accepted it. The last snapshot showed zero events for up to two minutes before going stale. Both journals already held one 272-byte reservation. After collection the first needed the original bytes back. The second recovered offline without repeating the pin. Both kept one charge.

In an earlier prototype, two inbox jobs left 122,803 bytes below Kubo’s storage limit. The replica paused without downloading. The worker published a third job and all three pins survived. On retry with more headroom the replica pinned the waiting message. Recovery also passed with a private checkout and a test image that grants read access to the public sources. In the isolated image test the first peer timed out and the second served the signed signal. This establishes a read at that moment. A separate four-message test with offline Kubo injected low and unavailable storage readings. Restoring both let two more pins fit the original 696-byte budget. Only the 1,480-byte message needed a higher allowance. One scan and four pin requests sufficed. An immediate restart did not bypass the retry time.

M4 journal (`kubo-replica-journal-v1`): 46 replication tests and all 841 production tests passed on Node 24.22.2. The M1 outage test passed separately. In an isolated service prototype I stopped the writer just before and just after Kubo accepted a pin. Both restarts kept one charge. Only the first needed another download. Packaging the service remains M5.

The indirect pin regression failed with `pin_uncertain` before the fix. All 811 production tests passed on Node.js 26.12.1 after the fix.

The M4 transfer module can verify, pin and audit a single message. On Node.js 24.24.0 all 792 production tests passed. In a local variant of M1 I dropped a successful pin reply. A new process confirmed the copy with zero downloads and zero writes. I then removed the fixture pin and collected the block. A fresh verification repaired it. After A stopped and B restarted, C retrieved the message but not the control. This used a test reservation callback. The journal tests above now exercise the durable callback.

M3: 20 scanner and discovery tests and all 798 production tests passed on Node 24.24.0. I killed a disposable scanner immediately before and after SQLite committed block 3 with 40 synthetic events. Before commit, reopening showed zero events and next block 3. One retry recorded all 40. After commit, reopening showed 40 and next block 4 without replay. The committed test aborts the cursor update after insertion to exercise rollback deterministically.

M1 proved direct transfer with a known holder. M5 now asks the reader to try the listed routes without knowing which peer holds the message.

After integrating [M1](https://github.com/oyaprotocol/oya-commitments/pull/337) with M2, the outage test and all 797 production tests passed on Node 26.12.1. In a separate three-daemon experiment on an internal Docker network, B went from one desired, one peered and zero connected to one connected. It fetched a fresh raw block both before and after restart. Its operator peer remained configured and reconnected. The experiment used a test transport to address the isolated containers. Public reachability still needs operator testing.

The isolated hosted Kubo accepted the same envelope twice. With no route to the home store it could not read an unrelated CID. After stopping home, restarting the replica and collecting garbage, a cold reader recovered the exact envelope. The packaged worker now starts offline. In `npm run test:inbox:docker`, a fresh reader retrieved a 131,072-byte report after hosted restart and garbage collection. A home-only block stayed unavailable. The disposable host allowed private Docker addresses on its isolated swarm for that read. Public reachability still needs an external check.

## Context and Orientation

Paths below start at the repository root. Runtime paths beginning with `src/`, `test/`, `scripts/` or `peers/` are relative to [node/production](../node/production/).

1. [src/inbox/processor.mjs](../node/production/src/inbox/processor.mjs) uses [publishSignedMessage](../packages/messages/src/handlers/publish.ts) to publish a JSON object containing `text`, `signer` and `signature` in that exact order. The publisher pins those bytes before logging. [Ledger.sol](../contracts/src/Ledger.sol) emits `Log(node, cidKeccak256Hash, cid)`. The event's node is the caller. The client who signed the message may be a different address.
2. [discoverLedger](../node/production/src/discover-ledger.mjs) finds transaction hashes and block-wide log indices through an Ethereum RPC endpoint, a service that answers requests for chain data. [verifyLedgerSnapshot](../node/production/src/ledger-evidence.mjs) checks the chain, receipt, event and canonical block before fetching bytes. [verify-ledger.mjs](../node/production/src/verify-ledger.mjs) also checks signed message encoding. Reuse these paths and preserve the existing one-shot tools.
3. [The worker stack](../node/production/inbox/compose.worker.yaml) keeps Kubo data in a named volume and starts Kubo with `--offline` and no published swarm ports. Kubo's [administrative RPC](https://docs.ipfs.tech/reference/kubo/rpc/) on port 5001 stays private. Only Kubo opens its repository. Each replica uses its own Kubo identity and volume.
4. [The directory](../node/production/peers/testnet-directory.json) identifies Oya publishers by Ethereum address. A Kubo peer ID identifies a different key used for transport. An inbox hostname may lead to a different machine. Never derive a swarm address from the inbox URL.

## Plan of Work

### M1. Prove the transfer path

[scripts/test-kubo-replication.mjs](../node/production/scripts/test-kubo-replication.mjs) reads the worker image pin. It simulates one finalized Ethereum block and its Ledger event in memory. The message signers are disposable. All transfers use real Kubo daemons. Only their swarm listeners accept connections from the internal Docker network. Public routing, bootstrap, local discovery and relays are disabled.

A pins two raw blocks. B connects only to A, checks the original bytes and signatures, and pins only the logged message. Stop A and restart B with its own volume. After collection B must still have that pin and the exact bytes offline. Only then start C. In the extended test, C tries an empty peer D first, disconnects, then connects only to B. C must miss both blocks offline before reading them online. Require the control to remain unavailable online and the logged message to match byte for byte. Never print peer identities.

### M2. Give operators control of peering

#### Restore selected connections

[The directory guide](../node/production/peers/README.md#optional-kubo-routes-for-replication) defines the optional public transport paths (multiaddresses) and privacy tradeoffs. `src/replication/peers.mjs` exports `createPeering({ directory, peerNodes, localPeerId, evidence })`. Pass the parsed bundled snapshot, approved Oya addresses, expected Kubo ID and the existing evidence settings. Use a literal loopback origin for `ipfsUrl`. The module uses `@multiformats/multiaddr` and `multiformats`. Keep its address exclusions aligned with the IANA [IPv4](https://www.iana.org/assignments/iana-ipv4-special-registry/) and [IPv6](https://www.iana.org/assignments/iana-ipv6-special-registry/) special-purpose registries.

Use `publishers` for the complete sorted publisher list. Call `reconcile(signal)` once or consume `watch(signal)` immediately and every minute until cancellation. The watcher checks `/id` at the start, before each add and before reporting counts. Stop it before replacing Kubo because a check and an add are separate requests. After an uncertain add, read `/swarm/peering/ls` again. The `desired`, `peered` and `connected` counts refer to selected nonlocal identities. `connected` counts distinct matches in `/swarm/peers`, not routes or copies of a message. Investigate `identity_mismatch` before resuming with a different repository. `unavailable` leaves unknown counts null. For `degraded`, check reachability and let Kubo reconnect. Wire this into the separate service in M5.

Run `node --test node/production/test/replication-peers.test.mjs` from the checkout after installation. The recording transport tests should pass, including a change of Kubo between two adds. To repeat the transport experiment, use the isolated M1 network with the third daemon as an operator peer in B’s `Peering.Peers`. In the test transport only, translate the selected fixture route to A’s container IP on the way to B’s loopback RPC. Give B no listed route. Require one add and a block transfer. Restart B, confirm the runtime entry disappeared and repeat with a fresh block. Verify the configured peer and its connection both times.

If `peered` matches `desired` but `connected` stays null, check the byte size of the local `/api/v0/swarm/peers` response without logging peer addresses. It lists the whole swarm. A reply over 128 KiB exceeds the watcher’s read limit even when the selected peers are connected. Check those connections directly with `ipfs swarm peers` before changing peering. A smaller selection won’t shrink the reply.

In M5, treat cancellation as normal shutdown whether `watch` finishes between passes or rejects during a request or timer. Only handle a rejection as cancellation if the service signal is aborted and the error is its reason or an `AbortError`. Propagate other failures.

#### Keep signed inbox messages available while the worker is offline

The inbox checks the worker’s CID against the signed job and pins the matching bytes on a separate public Kubo peer. This path uses HTTPS rather than a swarm connection to the worker. Mycelium checks use the configured read-only evidence endpoint. After local approval the writer pins the frozen report locally and sends those bytes to `/v1/worker/report/publish`. The host checks the CID, recursive pin and offline read. The worker compares the CID and exact readback before reserving and signing locally. A missing route or mismatch stops the attempt. Reconcile spent approvals before retrying.

For the hosted component, run `node --test test/publication-store.test.mjs` from `node/production`. Use the source-build procedure in [the inbox guide](../node/production/host-inbox.md#hosted-publication-store-source-builds) with disposable storage and IPFS-only test jobs. Require a local pin and a separate hosted pin. Stop the worker, restart the replica, collect garbage in the disposable repository and check exact retrieval from a fresh reader. Verify a second block stored only at home is unreachable while home is online. Repeat with the hosted peer unavailable and require no checkpoint acknowledgement or fallback to public home dialing.

### M3. Record every matching Ledger log before moving on

For a local check run `node --test node/production/test/replication-scan.test.mjs node/production/test/discover-ledger.test.mjs` from the repository root after installation. The mock provider returns two different messages. On restart both positions are pending and the next query begins after the committed range. The test fails on any receipt or content request.

Use `openReplicationStore(directory, { evidence, startBlock, maxEvents, localPeerId, publishers })` from `src/replication/store.mjs`. Give it a dedicated, initially empty mode-0700 directory. Use the Sepolia Ledger settings, the expected ID of the replica that will retain the blocks and the full `publishers` list from `createPeering`, including entries without routes. For a hosted replica use its own ID, never the offline home worker’s ID. The scanner makes no Kubo calls. The mode-0600 `replica.sqlite` binds those identities and the inclusive start. Use the deployment block or earlier for full backfill. A later start gives partial history. Sender grants and peering selections are separate.

Call `await store.scan(signal)` and use `store.close()` when done. `src/replication/scan.mjs` checks the chain, the `finalized` tag and saved hashes. It shares the discovery query and position validator. Scan at most 1,024 blocks under one deadline. Split the range in half, left first, if an `eth_getLogs` HTTP 200 reply exceeds 128 KiB or the provider returns a recognized range or result limit on HTTP 200 or 400. Other oversized replies pause the scan with `discovery_failed`. Retry from `nextBlock` without splitting the range. After 32 log queries yield to the next pass. `more` means work remains. `paused` gives a reason and `nextBlock`, the first uncommitted height. For `block_limit` obtain a complete response for that block before continuing. For `event_limit` review the capacity needed for the entire page before raising `maxEvents`. Stop and reconcile any chain or identity conflict.

Recheck the page end. In one transaction save every position with its observed block number and hash, then move the cursor, even for an empty page. Within this chain and contract the key is transaction hash and block-wide log index. `store.progress()` reports the cursor and event count. `store.pendingBatch()` returns the first 32 pending positions for inspection. Even 40 logs in one block are recorded together. `caught_up` describes only the chosen RPC's answers. It cannot rule out silent omissions or establish that any bytes are available.

Keep the closed state directory on rollback. Earlier one-shot tools ignore it. This reader requires the same version and identity. If first-time setup was interrupted before a valid journal was created, preserve the directory and confirm there is no prior work before using a fresh one. Never reset an unknown journal.

### M4. Verify content, retain it and repair gaps

Use the private loopback API of the replica you intend to measure. Set `localPeerId` to that peer’s trusted ID. A pin on the offline home node cannot confirm a hosted copy. For a cloud replica, run the transfer process beside the hosted Kubo. A successful inbox publication confirms retention at publication time. It does not show that the replica scanned the Ledger or still has those bytes today.

Call `createReplica({ evidence, localPeerId, publishers, directory })` in `src/replication/replicate.mjs` with the journal’s trusted publisher list, peer ID and state directory. Pass the same complete set of registered publishers to the store and transfer module. Selecting fewer peers must not narrow eligibility. `copy(position, reserve, signal)` takes one M3 position. The caller must commit the reservation in step 1 before `reserve(cid, byteCount)` returns true. False prevents a write. The journal distinguishes a shared reservation, a capacity wait and a conflict. A thrown journal error stops the caller. On an uncertain write call `audit(cid, signal)` first. Only `pinned` confirms a local pin and matching offline bytes. Keep the reservation on any other result. Quarantine `conflict` and investigate `identity_mismatch` before continuing.

Run `node --test node/production/test/replication-pins.test.mjs` from the repository root. The tests use synthetic receipts and Kubo responses. The source module requires a trusted loopback Kubo API. Kubo can advertise pins publicly. Before fetching, require at least 128 KiB free on the journal filesystem and at least 128 KiB between Kubo’s `RepoSize` and `StorageMax`. The latter is a garbage collection threshold, not a measure of free disk space.

If a receipt names a different CID for a previously verified log, the replica reports `cid_identity` and retries later. It skips the download and keeps any existing reservation. Compare the receipt with a trusted Ledger record. The scanner only records finalized logs, so also check that you’re connected to the intended RPC endpoint.

`verifyLedgerSnapshot` supplies the publisher, block hash and transaction at the receipt index to the pre-fetch check. Compare these with the scanned transaction, height and block hash. Before fetching, apply one eligibility check to the authenticated event: on testnet, is its publisher registered? Keep that check separate so mainnet can instead verify payment for this log. Decide eligibility per event, not per CID. Require a canonical CIDv1 raw block with a 32-byte SHA-256 digest before traversal. Retain each eligible event position but share one reservation and pin per verified CID. Classify malformed claims, ineligible events, batches and unsupported formats separately from missing bytes.

For a raw block the CID commits directly to the bytes. Reject content larger than 128 KiB, including streamed responses without a length. Reuse the verifier's deadlines, redirect refusal, response cap and exact digest check. Request the verified bytes with `returnContent: true`. Use `checkMessageBytes` from `src/verify-ledger.mjs` for both saved and newly retrieved content. Verify the client signature with `verifySignedMessage`, require exactly the publisher's serialization and reject extra fields. Never execute message text. A verified event alone is insufficient to authorize a pin.

The journal owns step 1. `src/replication/kubo.mjs` handles steps 2 and 3. Keep the verifier read-only.

1. Reserve the verified byte count against the configured limit, once per unique CID. Commit a `pin_pending` row before changing Kubo. A pre-existing local pin can satisfy this work and counts against the logical budget.
2. Check local pin status. For a missing pin, use Kubo's `/api/v0/pin/add` for the checked raw CID only. A single raw block has no children. Preserve all existing pins. Require the exact expected CID in the result.
3. Treat an indirect pin as missing because removing the parent can release the message. Verify a direct or recursive pin with `/api/v0/pin/ls`. Read back with `/api/v0/block/get` in offline mode and compare the digest. Mark `pinned` and record the verification time only after both checks pass. The M1 fixture must prove this read cannot silently refetch a missing block.

**Daily audit and repair.** Check the oldest verified copies first on a rolling daily schedule. Repeat the pin and offline read checks from step 3. If a pin or block is missing, requeue the original event and reuse its reservation. Quarantine conflicting bytes and report the discrepancy. Never overwrite a conflicting archive or automatically unpin data.

Retry timeouts, absent providers and uncertain writes with bounded exponential backoff from 30 seconds to one hour, using persistent due times. Recheck chain evidence and policy before each new fetch. Alternate first attempts with due retries and audits so a gap cannot starve new work. Record deterministic invalid content as rejected. Treat RPC inconsistency as a verification gap. Deduplicate storage by CID only after verifying each event's eligibility.

#### Resume work and locate a missing copy

Use `openReplicationStore(directory, settings, { create: false })` to resume. For first setup only, use an empty private directory and omit the third argument. Before upgrading, check the hosted Kubo peer ID even with no peers selected. Set `maxPinnedBytes` to a positive safe integer in the scanner settings to enable `src/replication/retention.mjs`. Leaving it out keeps version 1 in scan-only mode.

Call `scan(signal)` and check the result before running `processOne(signal)` serially. Stop on a journal error, identity mismatch or conflicting history. In particular, reconcile `transaction_block_conflict` with a trusted provider before retrying. An ordinary `event_limit` wait still permits existing repairs. `processOne` returns `idle` when nothing can run yet. Close the store after outstanding calls finish.

Read `retentionStatus()` while holding the journal. `reservedBytes` includes uncertain and quarantined pins. `counts.pinned` counts unique copies at last verification. `linked` events share a reservation. `auditsDue` counts overdue checks, not missing messages. `lastAudit` is the latest attempt in Unix milliseconds, including inconclusive checks. On `conflict`, the replica stops retrying and keeps the reservation. The shared copy, its `linked` events and any capacity or retry waits for that CID move to `conflict` together. Opening an older journal reconciles these rows. Later eligible events for the same CID also end in `conflict` without another pin request.

`oldest` may be a storage wait. `oldestMissing` identifies the first confirmed gap by block and log index, or is null. Compare `missing` on that event (last confirmed absence) with `reason` (latest failure). A missing pin does not establish loss of the bytes. `lowSpace` and `capacityUnknown` count pauses before download. `spaceRetryDue` gives their earliest retry time in Unix milliseconds. A `capacity` wait instead needs room in the replica’s own byte budget.

### M5. Operate and observe an independent replica

Use `src/replication/main.mjs` with `init`, `once`, `run` and `status`. Follow the [replica procedure](../node/production/peers/README.md#set-up-a-separate-replica). Before opening the journal for work, compare the replica’s loopback `/api/v0/id` result with the configured `localPeerId`. Stop on failure or mismatch. Even with no selected peers this check matters: M2 returns `disabled` without contacting Kubo. Use the SQLite exclusive locking pattern from `src/mycelium/journal.mjs` in a separate database. Transactionally claim work and reconcile interrupted claims at startup. A second writer must fail before contacting peers. Keep `status` available during a run through an atomically replaced, owner-only summary with an observation timestamp. Mark a running service stale after two missed one-minute heartbeats. Stop taking work on shutdown, bound cancellation and leave unfinished work retryable.

The image includes `src/replication` via `node/production/.dockerignore`. `test/publish-image.test.mjs` checks the allowlist and mock release packaging. The Docker fixture exercises the built image. Use a separate non-root container sharing Kubo's network namespace, with the approved settings read-only and only the replication state directory writable. Never mount the Kubo volume, Docker socket, worker credentials or node signer into that process. Keep it outside the worker Compose project so normal upgrades can inventory their existing services. Stop the replica before replacing Kubo and reattach it to the new container after checking its identity.

**When downloads pause.** Show the last pause reason and observation time in `status`. For `low_space`, check both the journal filesystem and the hosted Kubo repository. Inbox pins share that repository and can keep growing while replication pauses. Check actual disk space on the host before adjusting `StorageMax` and restore headroom without removing pins. For `capacity_unknown`, restore access to the journal filesystem and Kubo statistics. Only a refused reservation (`capacity`) calls for reviewing the replica’s byte budget. Confirm the next retry closes the gap.

**Pilot checklist — optional daily comparison.** Audit every retained message the same way. For a shared sample, have operators select the same verified [Mycelium](../node/production/src/mycelium/check.mjs) signal for the UTC day and compare local pin status, offline read result and check time by chain, Ledger address, event position and CID. Use the signed signal to check the day, sender and receiving publisher without retaining its text in the report or accessing the sender’s private journal. If no signal was published, report “no sample,” not a replica failure. If a known sample is missing locally, report the gap.

In the fixture, select a verified signal by transaction hash and publisher. After A goes offline, let C request that CID and check the signed bytes. Report that independent read separately from B's local audit and the sender's original daily report. Simulate a delayed recovery too. A later successful read must preserve any original timeout or refusal.

A read records access at a point in time, as discussed in [Q031](../docs/gardener-dialogue.md#q031) and [Q036](../docs/gardener-dialogue.md#q036). It cannot establish continuous storage or independent ownership of a disk. Keep signing receipts a separate operator action.

## Next feature — candidate when capacity permits

`replica-history-expansion-discovery-v1` (investigation): adding a publisher still requires a new journal and rescan. Before proposing a migration, measure a rescan with a new publisher in a disposable history. Include old ineligible events and duplicate messages. Compare the number of new receipt requests and transfers. Keep the full registry guard until the benefit warrants another state transition.

## Concrete Steps

Run every command from the repository root. Use Node.js 24, npm, Python 3 and OpenSSL. Install dependencies in a development checkout. The first installation and Docker image pulls need network access. Tests use temporary fixtures and require no operator credentials, provider account, live chain, real funds or production IPFS repository.

    npm --prefix node/production ci --ignore-scripts --no-audit --no-fund
    node --test node/production/test/discover-ledger.test.mjs node/production/test/ledger-evidence.test.mjs node/production/test/peer-directory.test.mjs node/production/test/mycelium-days.test.mjs node/production/test/retrieval-attestation.test.mjs

Run the extended M1 test with Linux containers and Docker Compose. The script prints its disposable project name. Expect B → A and C → B transfer results and a failed read for the unpinned control. It uses four independent Kubo repositories, separate replica state and settings, an internal network and no published ports. Never run garbage collection against an operator repository.

    npm --prefix node/production run test:replication

Run the replication tests below.

    node --test node/production/test/replication-peers.test.mjs node/production/test/peer-directory.test.mjs
    node --test node/production/test/replication-scan.test.mjs node/production/test/discover-ledger.test.mjs
    node --test node/production/test/replication-pins.test.mjs node/production/test/ledger-evidence.test.mjs
    node --test node/production/test/replication-retention.test.mjs
    node --test node/production/test/replication-runtime.test.mjs node/production/test/publish-image.test.mjs
    npm --prefix node/production test
    git diff --check

The M5 harness builds the current image. Keep private settings at mode 0600. The test shares B’s network namespace with `node/production/scripts/replication-ledger.mjs`, a loopback fixture for one synthetic Ledger event. It translates selected routes into addresses on the internal network. D, the first listed candidate, must miss. B must supply the message. Expect one discovery, one effective pin, a timeout then a verified read. The test does not use the public network for retrieval.

## Validation and Acceptance

| Milestone | Evidence required |
| --- | --- |
| M1 | A is offline, B has restarted and collected unpinned blocks, and fresh C can retrieve the exact bytes only when B retained the block. Confirm distinct repositories and no public fallback. |
| M2 | Older entries still parse. Invalid, duplicate, private and self routes produce no dial. An outbound-only peer exchanges a block. A Kubo restart restores approved peering without dropping operator peers or changing message grants. The offline worker requires hosted retention before new signatures. An independent reader retrieves the approved report but misses an unrelated home block. |
| M3 | Test empty pages, a 33-log block, oversized responses, cursor crashes, duplicate indices, two events for one CID, missing receipts, wrong chains and changed block hashes. After restart, confirm both pending positions and the saved cursor survived without a fetch. |
| M4 | Test malformed signatures, noncanonical JSON, oversized responses, non-raw CIDs and unauthorized publishers. Expect zero pin calls. Lose the reply after a successful pin and restart. Expect one reservation, one effective copy and a verified offline read. Remove a fixture pin and prove repair. Make the first message unavailable and verify that the second is pinned while the first awaits retry. Restore the first provider and verify that the retry closes the gap. Separately, set the storage budget to exactly fit message X. Registered A logs X, then registered B logs X and Y in successive blocks. Expect three event positions, one reservation and one verified pin for X. Report Y as waiting for capacity, not missing or invalid. Raise the budget to fit both, restart and verify Y is pinned without charging X again. |
| M5 | With `peerNodes: []`, substitute the home peer ID for the hosted ID and require startup to stop before advancing the journal. Restore the hosted ID. In a disposable repository, let an inbox pin leave less than 128 KiB below `StorageMax` with replica budget to spare. Expect `low_space` in `status` and no download. Restore headroom and verify the pending copy succeeds on retry. With A offline, give fresh C only the Ledger record and pilot directory. List a reachable peer without the message first and B second. Do not tell C which peer has the message. Confirm an initial offline miss, then require C to retrieve and verify the exact signed bytes using only listed routes, with no public fallback. Kill and restart the replica, exhaust its budget and disconnect a peer. Check accurate status, redacted errors, worker responsiveness and unchanged original Mycelium results. Count exactly one original Ledger event and zero submissions or transaction broadcasts from the replica. Restart the Kubo container under the real packaging and confirm the replica reconnects, or exits and shows stale status. Confirm the replica called only the allowed Kubo routes. |

Before implementation handoff, review the complete diff and generated fixtures for secrets and machine-specific references. Repeat failed cases after fixes. Record actual results, resource use and outstanding limitations in this plan.

## Idempotence and Recovery

The Docker test creates a new project on every run. It removes its containers, network, volumes and test image on exit, including a handled interruption. After a hard kill, match the printed project name to its temporary directory and inspect `fixture.json`. From that directory run `docker compose -p PROJECT --env-file empty.env -f fixture.json down --volumes` with only that exact project name. Check for its local `PROJECT-node` image before removing that tag.

Back up the closed journal and stopped Kubo repository together. Opening a matching version 1 journal with `maxPinnedBytes` upgrades it to version 2 in one transaction. It preserves the cursor and pending positions and refuses unexpected event states. Never lower the limit below existing reservations.

If interrupted, preserve the entire stopped directory, including `replica.sqlite-journal`. Check an isolated copy with `{ create: false }` and omit `maxPinnedBytes` to check version 1 without upgrading. A refusal alone does not identify the version. Use the older scanner only after confirming version 1, consistent history and no later transfers. After commit it refuses version 2. Resume with the new reader and matching repository. Never clear a reservation by restoring an older journal.

Keep event progress and CID reservations in the same private database. On restart inspect any `pin_pending` CID locally first. Finish a landed pin after verification or resume its existing reservation. A full budget pauses new admissions and reports the oldest outstanding work. Resume after increasing the approved budget. Persist existing reservations across retries.

On a chain, Kubo identity or publisher-set change, stop and compare the saved binding with trusted settings. Preserve the old journal. For an approved change, start a new journal at the intended history boundary, account for retained pins and rescan. Never silently reset coverage or claim old results under a new policy. Keep historical summaries scoped to their original registry.

To disable the feature, stop its process. Keep pins and state. Back up a closed journal and the stopped Kubo repository separately. A journal alone cannot restore missing bytes. If all providers disappear, leave the gap visible until an original copy or verified backup becomes available. An operator can return the exact bytes to Kubo and let normal verification retry. No new job or transaction is necessary.

## Artifacts and Notes

On Node.js 24.24.0 all 141 baseline and 785 production tests passed. With Kubo 0.43.0, the three-volume run took 28 seconds. Synthetic finalized Ethereum block 1 named `bafkreih3l6nunjgxn22dnnfhdcup3e4nsnnl3bzbe5ed2ejpnnqwm3d6lm`. The SHA-256 digest on B offline and C after transfer matched `fb5f9b46a4d76eb436b4a718a8fd938d935abd872127483d112f6b61666c7e5b`. Each run generates new messages and identities.

C missed both messages offline, could not retrieve the control online and then read the logged bytes online and offline. Two local fault injections (omit the pin or pin the control too) each failed at collection. Success, both failures and SIGTERM left no project containers, volumes or network.

## Interfaces and Dependencies

The replica CLI runs in the locally built image at `/app/src/replication/main.mjs`. The journal uses Node's built-in `node:sqlite`. Require an owned mode-0700 state directory and mode-0600 regular settings file outside the checkout. For development the harness should exercise these invocations from the repository root, setting `SETTINGS` and `STATE_DIR` to absolute paths in its disposable fixture.

    node node/production/src/replication/main.mjs init "$SETTINGS" "$STATE_DIR"
    node node/production/src/replication/main.mjs once "$SETTINGS" "$STATE_DIR"
    node node/production/src/replication/main.mjs run "$SETTINGS" "$STATE_DIR"
    node node/production/src/replication/main.mjs status "$STATE_DIR"

Choose an unused path under a private directory. Run `init` only on first setup. Expect `{"initialized":true}`. Run `once` to completion, launch `run` as a managed child, then use `status` while the child is active. Terminate the child gracefully and verify another writer can resume.

- Reuse the validated evidence settings for chain ID, Ledger address, RPC and IPFS endpoints, optional separate authorizations and timeouts. Wrap them under `evidence`. Pin the pilot to the deployed Sepolia identity from `src/defaults.mjs`. Keep the Kubo endpoint on loopback. Give it the necessary pin and peering access through a trusted local connection. A read-only evidence proxy cannot perform these operations.
- Require `startBlock`, `maxPinnedBytes`, `maxEvents`, `localPeerId` and `peerNodes` alongside `evidence`. Use a nonnegative safe block number, positive safe integer caps and an explicit list of registered Oya addresses for peering. An empty list permits ordinary IPFS discovery. Reject unknown settings. Bound the event journal separately with `maxEvents` and pause before committing a page that exceeds it.
- The byte limit covers retained payloads. Kubo can cache unpinned blocks during verification. Check the private journal filesystem's free space and the local Kubo repository's reported usage against its storage limit before fetching. Pause new downloads on low space or unavailable capacity data. Never open the Kubo volume directly.
- `once` processes one bounded scan page and at most 32 due items. `run` repeats with one transfer at a time and a 30-second idle poll. Keep each network operation deadline-bound. `status` performs no network or signing operations. Read `error` for a writer failure separately from `reason` for a scan pause. Report the start, finalized head, scanned height, unique verified pins, reserved bytes, pending, rejected, missing, oldest gap, last audit and peer connection counts. Distinguish a caught-up cursor from complete coverage of eligible records returned in that interval.
