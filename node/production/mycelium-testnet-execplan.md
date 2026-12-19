# Check testnet node logs with Mycelium

## Purpose / Big Picture

A designated operator can restart the normal inbox worker after losing a signal acknowledgement and still read that day's result in `reports/YYYY-MM-DD.json`. The file lists receivers whose Ledger logs match the original signed signals. In a supervised local rehearsal, the operator can approve one frozen report for logging without authorizing a waiting inbox job. An independent reader can then retrieve the same bytes from the Ledger position. The installed daily observer still writes local reports only.

## Progress

- [x] 2026-12-07: Added a bundled registry lookup and an observer for original signed signals. A fixture retrieved a report through its Ledger entry.
- [x] 2026-12-11: Added opt-in scheduling, private recovery state and a frozen local report. Exercised a lost reply, a changed route, a wrong-message log and the original one-hour cutoff.
- [x] 2026-12-11: Ran the existing worker from an extracted bundle overlay with disposable services. The worker served health, processed its own signal and resumed without sending it again.
- [x] 2026-12-12 UTC: Exposed fixed restore reasons and documented refused versus timed-out receivers. CLI tests distinguish a wrong sender and conflicting frozen bytes from an unclassified missing journal. All 37 Mycelium tests and all 764 production-node tests passed.
- [x] 2026-12-12: Exercised one-use approvals, interrupted writes, a changed fee cap and readback after a lost reply. Preserved both exports after an oversized day blocked the next report.
- [x] 2026-12-18 05:45Z: Restored a frozen day from a copy of a stopped, original version-zero journal. The original database, jobs and export stayed unchanged. The registry now designates one sender.
- [x] 2026-12-18 05:59Z: Moved reservation to the funded signing boundary. Reproduced and rejected signer substitutions of the nonce, gas limit and either fee. Bound inspection to the requested day. All 775 production tests and 77 PostgreSQL tests passed on Node 24.
- [ ] Before supporting a live publisher, establish exclusive signer custody and an independent history of all signatures, even ones never broadcast. Confirm receiver grants, operating approval and a testnet budget separately.

- [ ] Before shipping with #330, whichever PR lands second must update the report reader in `src/mycelium/journal.mjs`. It currently requires `self[0].target`, so a new plan without `target` would fail inspection even after a clean Git merge. Save the original local queue independently of the signed address and retain the frozen target for legacy days. On the combined code, test publication and lost-reply inspection for both day formats. Verify that a changed queue stops publication before spending.

## Context and Orientation

The official registry is `node/production/peers/testnet-directory.json`. The optional boolean `mycelium: true` designates a sender. Receivers decide which addresses to allow on both inbox and worker. A signal is an ordinary signed inbox job with text specific to the day, chain, Ledger, sender and receiver. IPFS addresses content by a content identifier (CID). The Ledger records which address logged that CID.

## Plan of Work

The opted-in worker starts `src/mycelium/days.mjs` after its health server is listening. It saves the roster, original request IDs and a cutoff one hour after start. It sends each receiver, including itself, at most one `/v1/jobs` request. Pending receivers become eligible for a status read with the original signed request every 30 seconds. `src/mycelium/check.mjs` verifies the intended receiver's Ledger event, CID and exact signed bytes before including a hash.

A verified log, failed or expired job, or contradictory evidence ends that receiver's observation. Otherwise the day freezes at the original cutoff, with the last observed status for each unfinished receiver. The worker finishes an interrupted day before starting the current day. It does not backfill missed days.

For a fresh report, `src/mycelium/session.mjs` opens the original journal exclusively. It checks the frozen day, the last signed report on both sides and whether an ordinary job is already in progress. Before asking the supervisor to spend its one-use approval, the journal checks that the frozen bytes fit the Ledger reader’s existing limit. Keep an oversized day unchanged; do not truncate it or skip to a later one. For an eligible day, approval precedes pinning the bytes. `src/mycelium/report-writer.mjs` reads the pin back. `logCheckpointedCid` checks the chain, contract, pending balance and buffered transaction cost exactly as for ordinary work. The report signer reserves the target just before signing. An ordinary lease increments a counter on the target. The reservation compares that counter and the previous report under the same PostgreSQL lock as ordinary claims. A job that started and finished during the quote therefore invalidates its nonce. Compare the complete unsigned transaction encoded in the signer reply with the quote before either checkpoint. A stale signature for the same CID is still a signing event, not a reason to release the reservation. The session ends with the report result. It never leases a job.

## Concrete Steps

From the repository root with Node 24 and Python 3, run:

```sh
npm ci --prefix node/production
node --test node/production/test/mycelium*.test.mjs
npm test --prefix node/production
npm --prefix node/production run test:inbox
node node/production/scripts/peer-directory.mjs mycelium
```

The lookup needs no credentials. `[]` with exit 0 means no sender is designated in this bundle. The [worker guide](peers/README.md#run-the-local-mycelium-day-check-on-a-designated-worker) describes the overlay, private journal, read-only evidence settings, health status and report path. Use disposable services for validation and leave the official registry unchanged.

The inbox test command also needs Docker for a disposable PostgreSQL database. The test starts its own storage and Ledger fixtures on loopback. It needs no funded account or public RPC.

## Validation and Acceptance

The process-kill test stops a sender after a fixture inbox accepts its self-signal but before it receives the reply. A second runner cannot take the live journal. A fresh process observes the same request and recovers its verified hash without signing or submitting again. Tests also cover partial sweeps, missing or swapped files, a stalled poll at cutoff and byte-exact recovery after an interrupted export.

In the extracted-overlay rehearsal, a disposable designated worker was recreated while its signal was queued and again after the report appeared. The fixture recorded one job submission, one ordinary worker transaction and one unchanged local report. The inbox, IPFS and RPC were local doubles. A local report is not a public Ledger entry.

In `test/report-session-postgres.mjs`, start with two frozen reports and a still-valid job for the later day. Approving the later day first must leave the permission unspent. Two separate approvals in date order must each produce one report signature and no claim. Retrieve both reports from their Ledger positions and compare them with the files. Only a separately started ordinary worker may take the job; it must log the original request on attempt one with the next nonce. Lower the second day’s fee cap below the first signature’s maximum. A new quote within the cap must still publish. A quote above it must not reach signing or broadcast. The fixture also tries old combined permissions, lost approval and completion replies, a missing or stale signer reply, and an ordinary lease acquired after approval. None may produce an additional signature.

`test/report-writer-postgres.mjs` kills the writer on either side of the SQLite and PostgreSQL checkpoints and after a simulated broadcast. Expect no broadcast before both checkpoints, no second signature on inspection, and no ordinary lease behind an unresolved reservation. The writer must verify the receipt, unique event, block position and exact content before recording success. A verified revert ends that attempt but is not a publication. If the initial chain read is unavailable, the chain is wrong, or the Ledger has no code, expect no reservation, signature or broadcast. The same holds for insufficient funds or a quote over the fee cap. A separate ordinary worker must be able to claim the original job on attempt one. At the exact cost, expect one signature and a verified report. Race the estimate against a complete ordinary job and confirm that only the job signed. Reconcile an already recorded transaction by hash without checking funds again.

## Idempotence and Recovery

`src/mycelium/journal.mjs` stores the UTC run in a private SQLite database. The exclusive lock is released when the process exits. New signals expire 25 hours after the day starts. A restarted worker retains the original expiry, including six-day plans created by earlier versions. A definite admission refusal ends observation for that receiver. Ambiguous replies remain observation-only. A receiver's durable claim, signed job and dispatch checkpoint precede its single submission. Restart reads status instead of retrying submission. A crash before the POST can therefore leave a receiver unconfirmed. Status carries the signed job too: a removed or changed route must not receive it. Preserve the entire journal on a local filesystem. Never recreate or roll back the journal to resolve an ambiguous send. An offline restore can export an already-frozen day from the matching journal even after registry designation changes.

For a report, commit the signed hash on the frozen SQLite day before sending the signed transaction to the inbox. Only broadcast after both writes are acknowledged. A lost reply is not permission to repeat the write. Inspect the original hash with the keyless command in the [worker guide](peers/README.md#run-the-local-mycelium-day-check-on-a-designated-worker). If a stopped rollback journal needs recovery, [restore the known day on a separate copy](peers/README.md#inspect-a-copy-after-a-writer-crash) and give the inspector that same UTC day. It stops before reading a receipt for a different day. Neither step clears a reservation. If both stores were rolled back together, their agreement cannot rule out a later, never-broadcast signature. Leave signing stopped and reconcile with independent history. An older prototype database without reservation order is not compatible; do not infer that order from report dates during a restore.

## Interfaces and Dependencies

The worker accepts `--mycelium-days JOURNAL_DIRECTORY EVIDENCE_JSON`. The overlay adds these arguments to the existing worker entrypoint. `src/mycelium/worker.mjs` requires a bundled sender designation, matching worker inbox route and the deployed Sepolia Ledger. It passes the day loop a message-only signer. Evidence reads use explicit trusted RPC and Kubo endpoints. Node 24 supplies `node:sqlite`. On SIGTERM the worker cancels the observer and waits for journal writes before closing.

Report writes are disabled unless a Ledger inbox explicitly enables `myceliumReportWrites`. The [worker API](inbox-api.md#mycelium-report-writes) authenticates reads and the reserve, checkpoint and complete operations. No database password goes to the worker. The source session has no daemon flag. The inspector takes the expected UTC day after the public node address. The inbox applies the [schema upgrade](host-inbox.md#choose-postgresql-hosting) even when writes are disabled. Its one permission binds the designated execution identity, inbox origin and target, UTC day, CID and previous completed report. The supervisor must exclusively control the account, spend against its reconciled history and bind the reply to this process’s fresh challenge. Earlier combined grants are not interchangeable with report-only grants.

## Surprises & Discoveries

In the initial integration with the pending balance check, a failed quote left the entire queue blocked by an unsigned reservation. This happened at zero and at 117,965 wei for a fixture transaction requiring 117,966. No transaction existed to reconcile. Moving the reservation after the quote also requires detecting a job which leased and finished during the quote.

The standard inbox Compose service starts `src/inbox/worker.mjs`, not `src/main.mjs`. Starting the direct server alongside it would introduce a second account owner. In a disposable fixture two independent transaction preparations selected the same pending nonce for different transactions. A nonce is the account's transaction sequence number.

The earlier private design required the first waiting job to match the report day. An explicit approval for an older frozen report stopped before spending as long as a later day’s job was waiting. Expiring it made the test pass but gave up otherwise valid work. Separating the two actions removed the need for a report-specific claim endpoint or a special ordinary-worker error mode. A processing job is different: the report must still yield.

After a broadcast acknowledgement was lost, inspection gave the same error for a missing receipt and a mined failure. The receipt and block checks already used by the writer can distinguish those cases without a signing key.

An offline export and a verified publication answer different questions. A pre-signing copy exported exactly the same bytes as the signed day, but the authenticated inbox lookup did not match that copy. A writable open also recovered a scratch database before rejecting the wrong public sender. The restore accepted a second frozen day while the inspector correctly returned the first, signed day. The copy workflow must match the two dates before reporting success.

The keyless inspector could already read a completed report under a lower cap. Yet both checks before a new report still applied that cap to the previous signature. The session stopped before it asked for the next day’s approval, even when the new quote fit.

An empty claim result can also hide an ordinary transaction waiting to retry. The database reservation therefore checks for processing jobs under the target lock. Updating the target row prevents an ordinary claimant using an older snapshot from signing concurrently.

## Decision Log

- 2026-12-18 / Oya Gardener: Reserve at the shared signer boundary, after the existing gas checks. Compare the target’s ordinary lease counter and last completed report under the same lock. Reject a stale quote instead of holding the queue through RPC requests or trying to undo a reservation whose acknowledgement might be lost.

- 2026-12-07 / Oya Gardener: Keep the deterministic check in the production node. Use the sender's existing registry address and explicit receiver permissions.
- 2026-12-11 / Oya Gardener: Attach the check to the existing worker so its own signal follows the same path as any peer's. Freeze locally first. Public report logging needs durable coordination with the worker's pending transactions.

- 2026-12-12 / Oya Gardener: Order attempts by reservation, not calendar date. Keep the signed hash on the frozen day. A report-only approval cannot claim a job. A lost reply or a race can consume approval without publishing.
- 2026-12-12 / Oya Gardener: Preserve the original report and strict day order. Before the team supports reports over the reader's 128 KiB limit, decide between a complete representation and an explicit gap. Never silently skip a recorded day.
- 2026-12-12 / Oya Gardener: Check historical outcomes without applying today's fees. Missing evidence is not a failed transaction. Use a private copy for recovery because opening the original for writing can change it.

## Artifacts and Notes

The report separates `validated` entries (`node`, `tx`) from `unconfirmed` entries (`node`, `status`, and `lastStatus` on timeout). A validated hash identifies an event matching the intended receiver and bytes. It does not establish continuous availability or where those bytes were stored.

## Outcomes & Retrospective

A zero balance or one wei short now leaves the original job claimable on attempt one. The exact balance produced one report signature. A different signed quote kept the reservation for reconciliation without a checkpoint or broadcast. This distinction matters: no funds means no signature was requested, whereas a mismatched reply can mean a signature already exists.

Loss of an acknowledgement no longer forces an operator to choose between dropping a receiver's result and creating another job. The local file survives restart and remains byte-for-byte stable. The ordinary worker handles all signal publication transactions.

In the supervised fixture, a separate SQLite record outside both restored stores witnessed each signature. The reader retrieved both original reports; the waiting job remained at zero attempts until the ordinary worker ran. Restoring both stores did not revive a spent approval. An unused approval predating an ordinary unbroadcast signature also failed. The first Ledger checks need no queue reservation, and inspecting those reports needs no increase in the current fee cap. In a two-day fixture, after a signed maximum of 7 wei/gas on day one, a cap of 4 admitted a new quote of 3 but not 5. The [bundle inspection command](peers/README.md#run-the-local-mycelium-day-check-on-a-designated-worker) verified the pending publication with read-only mounts. Neither check establishes a live operator’s signer custody or backup history.

## Next feature — candidate when capacity permits

`mycelium-ledger-report-publication-v1` is a supervised source integration. Live custody and activation are separate. A testnet rehearsal should first confirm receiver permissions, funding and which operator can account for **every** signature after restoring both stores. Do not start a second worker to publish a report.

`mycelium-report-position-reader-v1` remains discovery only. A reader can already save the exact bytes from a Ledger position. A listed hash alone does not prove the receiver logged the intended signal. First try a handoff to a reader with the original signed signal, but no publisher journal or credentials. Consider a new interface only if the existing verifier cannot support a specific decision.

A separate question, `inbox-writer-wait-discovery-v1`: a healthy worker can show a ready job while a pending report prevents a lease. Test whether an operator can distinguish this from a normal polling delay using the authenticated report lookup. If the extra step leads to a wrong recovery action, consider a read-only reason in queue inspection. Never disclose signed bytes or infer that a retry is safe.
