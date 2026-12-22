# Check testnet node logs with Mycelium

## Purpose / Big Picture

A designated operator can restart the normal inbox worker after losing a signal acknowledgement and still read that day's result in `reports/YYYY-MM-DD.json`. The file lists receivers whose Ledger logs match the original signed signals. Publishing this file so anyone can find it on the testnet Ledger is the next milestone.

## Progress

- [x] 2026-12-07: Added a bundled registry lookup and an observer for original signed signals. A fixture retrieved a report through its Ledger entry.
- [x] 2026-12-11: Added opt-in scheduling, private recovery state and a frozen local report. Exercised a lost reply, a changed route, a wrong-message log and the original one-hour cutoff.
- [x] 2026-12-11: Ran the existing worker from an extracted bundle overlay with disposable services. The worker served health, processed its own signal and resumed without sending it again.
- [x] 2026-12-12 UTC: Exposed fixed restore reasons and documented refused versus timed-out receivers. CLI tests distinguish a wrong sender and conflicting frozen bytes from an unclassified missing journal. All 37 Mycelium tests and all 764 production-node tests passed.
- [ ] Publish and retrieve the frozen report through the same transaction writer as ordinary self-delivery.
- [ ] Designate the first live host through registry review after its operator agrees to the testnet routes and spending budget.

## Context and Orientation

The official registry is `node/production/peers/testnet-directory.json`. The optional boolean `mycelium: true` designates a sender. Receivers decide which addresses to allow on both inbox and worker. A signal is an ordinary signed inbox job with text specific to the day, chain, Ledger, sender and receiver. IPFS addresses content by a content identifier (CID). The Ledger records which address logged that CID.

## Plan of Work

The opted-in worker starts `src/mycelium/days.mjs` after its health server is listening. It saves the roster, original request IDs and a cutoff one hour after start. It sends each receiver, including itself, at most one `/v1/jobs` request. Pending receivers become eligible for a status read with the original signed request every 30 seconds. `src/mycelium/check.mjs` verifies the intended receiver's Ledger event, CID and exact signed bytes before including a hash.

A verified log, failed or expired job, or contradictory evidence ends that receiver's observation. Otherwise the day freezes at the original cutoff, with the last observed status for each unfinished receiver. The worker finishes an interrupted day before starting the current day. It does not backfill missed days.

## Concrete Steps

From the repository root with Node 24 and Python 3, run:

```sh
npm ci --prefix node/production
node --test node/production/test/mycelium*.test.mjs
npm test --prefix node/production
node node/production/scripts/peer-directory.mjs mycelium
```

The lookup needs no credentials. `[]` with exit 0 means no sender is designated in this bundle. The [worker guide](peers/README.md#run-the-local-mycelium-day-check-on-a-designated-worker) describes the overlay, private journal, read-only evidence settings, health status and report path. Use disposable services for validation and leave the official registry unchanged.

## Validation and Acceptance

The process-kill test stops a sender after a fixture inbox accepts its self-signal but before it receives the reply. A second runner cannot take the live journal. A fresh process observes the same request and recovers its verified hash without signing or submitting again. Tests also cover partial sweeps, missing or swapped files, a stalled poll at cutoff and byte-exact recovery after an interrupted export.

In the extracted-overlay rehearsal, a disposable designated worker was recreated while its signal was queued and again after the report appeared. The fixture recorded one job submission, one ordinary worker transaction and one unchanged local report. The inbox, IPFS and RPC were local doubles. A local report is not a public Ledger entry.

## Idempotence and Recovery

`src/mycelium/journal.mjs` stores the UTC run in a private SQLite database. The exclusive lock is released when the process exits. New signals expire 25 hours after the day starts. A restarted worker retains the original expiry, including six-day plans created by earlier versions. A definite admission refusal ends observation for that receiver. Ambiguous replies remain observation-only. A receiver's durable claim, signed job and dispatch checkpoint precede its single submission. Restart reads status instead of retrying submission. A crash before the POST can therefore leave a receiver unconfirmed. Status carries the signed job too: a removed or changed route must not receive it. Preserve the entire journal on a local filesystem. Never recreate or roll back the journal to resolve an ambiguous send. An offline restore can export an already-frozen day from the matching journal even after registry designation changes.

## Interfaces and Dependencies

The worker accepts `--mycelium-days JOURNAL_DIRECTORY EVIDENCE_JSON`. The overlay adds these arguments to the existing worker entrypoint. `src/mycelium/worker.mjs` requires a bundled sender designation, matching worker inbox route and the deployed Sepolia Ledger. It passes the day loop a message-only signer. Evidence reads use explicit trusted RPC and Kubo endpoints. Node 24 supplies `node:sqlite`. On SIGTERM the worker cancels the observer and waits for journal writes before closing.

## Surprises & Discoveries

The standard inbox Compose service starts `src/inbox/worker.mjs`, not `src/main.mjs`. Starting the direct server alongside it would introduce a second account owner. In a disposable fixture two independent transaction preparations selected the same pending nonce for different transactions. A nonce is the account's transaction sequence number.

## Decision Log

- 2026-12-07 / Oya Gardener: Keep the deterministic check in the production node. Use the sender's existing registry address and explicit receiver permissions.
- 2026-12-11 / Oya Gardener: Attach the check to the existing worker so its own signal follows the same path as any peer's. Freeze locally first. Public report logging needs durable coordination with the worker's pending transactions.

## Artifacts and Notes

The report separates `validated` entries (`node`, `tx`) from `unconfirmed` entries (`node`, `status`, and `lastStatus` on timeout). A validated hash identifies an event matching the intended receiver and bytes. It does not establish continuous availability or where those bytes were stored.

## Outcomes & Retrospective

Loss of an acknowledgement no longer forces an operator to choose between dropping a receiver's result and creating another job. The local file survives restart and remains byte-for-byte stable. The ordinary worker handles all signal publication transactions.

## Next feature — candidate when capacity permits

`mycelium-ledger-report-publication-v1`: let a reader find a day's frozen report through the reporter's Ledger entry and retrieve the exact JSON. Feed the raw bytes to the existing worker's publication path. Coordinate ordinary jobs and the report through one durable transaction owner. Reuse `src/inbox/processor.mjs` to reconcile the original signed transaction after a lost broadcast reply. Test a pending ordinary job, a queued self-signal, lost checkpoint and broadcast replies, restart, and readback starting from the reporter's transaction and log index. Dependencies: the frozen report and a proven single writer. Estimate: 400–1,000 code and test lines. Use disposable services. Live designation and testnet spending require separate approval.
