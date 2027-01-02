# Read Mycelium evidence through the hosted inbox

## Purpose / Big Picture

A Mycelium sender asks other nodes to publish signed messages. After a receiver reports a Ledger transaction, the sender checks the transaction and downloads the signed bytes identified by the content identifier (CID). An offline home IPFS daemon (Kubo) cannot fetch a remote message. Give the verifier bounded, authenticated reads from the sender's own hosted Kubo while leaving the home publisher offline.

## Progress

- [x] 2027-01-02 01:14Z. Traced the hosted network, proxy, verifier, day journal and release packaging.
- [x] 2027-01-02 01:16Z. Implemented the scoped endpoint, automatic worker selection, report inspection and a known-CID check.
- [x] 2027-01-02 01:22Z. Verified remote publication, authentication, failure handling and isolation. Updated installation, upgrade and recovery guidance.
- [x] 2027-01-02 01:32Z. Strengthened input validation and the fixture checks.
- [x] 2027-01-02 01:33Z. Repeated the full production and Docker inbox suites successfully. The next operational check is a remote CID after both hosts receive the updated image.
- [x] 2027-01-02 02:15Z. Reproduced the supervised session setup failure in the separate PostgreSQL suite. Passed the scoped credential to the session and verified both automatic reader configurations, custom reader recovery and unchanged approval behavior. All 84 inbox tests and 888 production tests passed.

## Surprises & Discoveries

The existing HTTPS proxy forwards the worker path to the inbox. The inbox already reaches Kubo on its private network. The verifier appends the Kubo cat path to its configured base and checks both the CID and expected signed bytes. No new network port is necessary.

An explicit loopback URL can still point at an offline daemon. Requiring operators to remove that setting would leave existing senders on the failing path.

The supervised publisher in `src/mycelium/session.mjs` prepares its own reader outside ordinary worker startup. Missing authorization stopped it before recovery. The PostgreSQL inspection fixture also depended on an explicit loopback service to simulate damaged blocks.

## Decision Log

2027-01-02, Codex. Use a separate queue-scoped read credential derived in memory on each host from the existing random worker secret. This works with Keychain startup and rotates with that secret. Only the worker's own trusted inbox receives it. Use a fixed raw block read with a size limit and deadline. Keep all verification on the worker.

2027-01-02, Codex. Select the hosted reader on designated Sepolia deployments when the private evidence file omits the IPFS URL or names a bare unauthenticated HTTP loopback origin. Preserve custom HTTPS, path and authenticated readers. Support explicit opt-out for local proxies and an independent inbox enable switch. No private files are rewritten.

2027-01-02, Codex. Derive the same target-scoped read authorization at supervised session setup. Keep the supervisor's spending decision separate. Exercise the real reader against only the bytes published to the test inbox and compare pending report inspection through both readers.

## Outcomes & Retrospective

The fixture reproduced an unavailable remote signal and verified it through the hosted path with one submission. A different signed message still failed. A successful read establishes current availability. It cannot identify which provider served the block or guarantee future retention. Missing transaction receipts remain a separate source of unavailable evidence.

## Context and Orientation

Under `node/production`, `inbox/compose.yaml` connects the hosted inbox to the publication daemon. `inbox/compose.worker.yaml` runs the offline home daemon. `src/inbox/http.mjs` authenticates requests. `src/mycelium/worker.mjs` prepares private reader settings. `src/peers/send.mjs` and `src/ledger-evidence.mjs` check receipt, caller, event and bytes. The day journal freezes the result after the observation window. Reuse it unchanged.

## Plan of Work

First implement a single authenticated POST accepting one canonical raw CID. Rebuild the private Kubo request and bound concurrent reads. Next wire the worker's own inbox origin and scoped authorization into daily verification and report recovery. Support explicit custom readers. Add a read-only deployment check for a known CID. Finally run the two sides together with disposable fixtures and update the operator guidance.

## Concrete Steps

From the repository root use Node 24 and run `npm --prefix node/production ci --ignore-scripts --no-audit --no-fund` for a clean install. Run `node --test node/production/test/hosted-evidence.test.mjs node/production/test/mycelium-worker.test.mjs` and `npm --prefix node/production test`. Expect zero failures. Run `git diff --check` and inspect the complete change.

With Docker and Foundry available, run `forge build --root contracts` from the repository root to produce the Ledger artifact, then `npm --prefix node/production run test:inbox:docker`. The isolated project tests HTTPS against a real hosted Kubo after restart and garbage collection. The offline home daemon lacks the test block. The worker command must report a verified hosted read.

Also run `npm --prefix node/production run test:inbox` from the repository root with Docker available. The PostgreSQL suite launches the supervised publisher and a separate read-only inspector. Expect one hosted read for each successful session, no ordinary job claims and identical recovered report evidence with either reader.

## Validation and Acceptance

Exercise a signed remote job with a matching Ledger event, local miss and hosted hit. Confirm verification succeeds and wrong content still fails. Reject unauthorized, malformed, oversized and non-read requests. Check the worker secret cannot be used as a reader credential or the reader credential as a worker. Test disabled deployments, manual settings and rotation. Use local fixtures without real secrets, paid resources or public transactions.

## Idempotence and Recovery

Read checks may be repeated. Preserve the journal and settings across upgrades. Upgrade the inbox before the worker. For rollback, restore the prior reader settings and matching image using the deployment guide. Do not resubmit jobs or modify frozen reports.

## Artifacts and Notes

The implementation ships inside the node image. The bundled operator guides describe how to verify a previously published CID. Store operator evidence outside Git. All 888 production tests passed, along with the Docker inbox test using PostgreSQL, Caddy, Kubo and local Anvil chains.

## Interfaces and Dependencies

Use the existing worker token and inbox URL, Node crypto, the private publication RPC and the existing HTTPS worker route. Keep database, signer and Kubo administration credentials outside the reader. No external service is required for the automated tests.
