# Retain verified bytes from one Ledger range

Maintain this plan according to `PLANS.md`.

## Purpose / Big Picture

Operator action: choose two mined block numbers, a verifier settings file, and an existing private history directory. Result: retain exact bytes named by their content identifier (CID), and see which transaction/log positions still need attention. Existing path: `discover-ledger.mjs` lists positions, then `verify-ledger.mjs --save` requires a separate input per position and refuses existing destinations. Neither alone retries a mixed range. Dialogue Q022, Q024 and Q030 motivate historical retrieval; retention here is a local observation, not a fee or finality decision.

## Progress

- [x] 2026-12-30 01:38Z: Replayed two Ledger calls in one transaction. With one event hidden from discovery, the command reported success even though its receipt listed both.
- [x] 2026-12-30 01:41Z: Checked discovery against the receipt and tested disagreement, retry and mixed transactions.

- [x] 2026-12-06 05:10Z: The range command now identifies the expected archive file after verifying the event and block. A restore drill kept the report separate and ran the existing offline check against three files: intact bytes matched, an omitted file was unreadable, and altered bytes mismatched.

- [x] 2026-11-25 03:33Z: Checked the pinned base, related branches, existing discovery, single-record save and offline check. Recorded operator action before implementation.
- [x] 2026-11-25 03:37Z: Implemented retention and exercised partial success, retry, conflicting bytes and bounded rejection. On Node 26.12.1, 77/77 focused and 696/696 production tests passed, with no skips.

- [x] 2026-11-25 04:36Z: Resolved the #245 test overlap and repeated focused (77/77) and production (696/696) validation on Node 26.12.1, with no skips.

- [x] 2026-11-25 04:44Z: Reproduced cancellation during the local content check. The verifier now reports `deadline` and retention preserves that result instead of reporting `already_saved`. All 697 production tests passed with the private temporary directory described below.

- [x] 2026-12-01: Added explicit one-block selection to the existing retention command. (superseded below).
- [x] 2026-12-02: Replaced the selection file with the ordinary one-block range command. See the [operator procedure](../node/production/discover-ledger.md).

## Surprises & Discoveries

Two queries each omitted a different log of the same transaction. Both saved the same files. Comparing filenames or the number of results missed the disagreement. The receipt already contained the two distinct log indices.

The first overlap check against #245 conflicted only in the imports of `node/production/test/ledger-evidence.test.mjs`. The range test needs the existing child-process fixture, not a separate `execFile` import.

A candidate from discovery contains no CID. A retry must authenticate the receipt and its block again before trusting a saved file.

On a 33-log block, whole-range retention wrote nothing. Keeping two records with the single-record verifier needed two input files and two commands. Retrying a good copy fetched it again and exited 3 because its destination already existed.

## Decision Log

- 2026-12-30 (Oya Gardener): `ledger-receipt-coverage-v1` checks all positions for the selected Ledger and event in each verified receipt. Discovery is unfiltered by CID, so it should include every one. Match the set of block-wide log indices per transaction before consulting the archive. Keep the single-record verifier scoped to its requested event.

- 2026-12-06 (Oya Gardener): `retention-report-cids-v1` adds an optional `cid` to each existing result rather than a separate inventory command. Discovery positions do not identify local files. A receipt may already contain a CID when block verification fails, so only report it after the Ledger check succeeds and the block is in range. `outcome` still describes the bytes.

- 2026-12-02 (Oya Gardener): After pemulis questioned the manual selection, use identical range endpoints to retain all returned positions in one block. Keep the aggregate guard for multi-block scans. A single discovery response is byte-bounded, but verification time and disk use grow with the number of records.

- 2026-12-01 (Oya Gardener): For `retention-dense-block-resume-v1`, accept an edited discovery array of 1–32 transaction hashes and block-global log indices. Validate the entire list before any requests. Reuse the existing receipt, current block, digest and no-replace file checks. No cursor, implicit page, or change to the range limit.

- 2026-11-29: Accept the full operator range. Split it inside discovery to share one deadline and preserve chain order. Count retention candidates across chunks before writing any files.

- 2026-11-25 / Hermes: Use an explicit rerun, not a queue or progress file. A fresh scan and local digest check tolerate interruption and avoid trusting stale names after a chain reorganization.

- 2026-11-25 / Hermes: Share the existing bounded subprocess runner between the verifier and range tests. Keep verifier-specific arguments in `cli` and keep the loopback fixture in one file.

## Outcomes & Retrospective

The range command reports `discovery_conflict` for a disagreement instead of treating an incomplete list as success. Check the provider and rerun the original range. A transaction omitted entirely from discovery still goes unseen.

The loopback CLI recovered a missing file without another content request for its neighbor. Reusing the single-record fixture avoided duplicating the Ethereum receipt and binary CID setup. The shared runner now gives both commands the same timeout and restricted test environment.

A single-block retry rediscovers current positions and rechecks their receipts and local bytes. Success covers the records returned by this scan, even if a reorganization changed the result since the previous run.

## Context and Orientation

Under `node/production/src`, `discover-ledger.mjs` asks the selected Ethereum RPC (chain data service) for logs emitted by the Ledger contract. `ledger-evidence.mjs` authenticates a candidate against its receipt, canonical block and raw CID digest. The verifier already bounds each request and response. `verify-ledger.mjs` writes verified bytes by hard link without replacing files.

## Plan of Work

Add `retain-range.mjs` and a command guide. Reuse discovery, stop verification before remote content retrieval for an authenticated local copy, and share the existing save operation. Test through a loopback chain and content service. Package the command alongside discovery.

## Concrete Steps

From the repository root run `npm --prefix node/production ci --ignore-scripts --no-audit --no-fund`, `node --test node/production/test/ledger-evidence.test.mjs`, and `npm --prefix node/production test`. Run `git diff --cached --check` and inspect the complete staged change before committing.

## Validation and Acceptance

On December 30 the new CLI regression first got exit 0 instead of 2. After the change, all 852 production tests passed on Node 24. Replaying receipts from an isolated Anvil chain with one of two Ledger logs omitted from the query skipped that download and saved the unrelated transaction. Restoring the query and retrying downloaded one file for the two positions.

On December 6 the revised 33-record CLI test failed against unmodified `retain-range.mjs`: the rows had no CIDs. On Node 24.22.2, all 84 focused discovery and evidence tests passed after the change. Conflicts, unavailable bytes and content mismatches name the expected CID; a wrong block hash and an out-of-range receipt do not. The production suite passed 717/718. Its extracted-bundle history assertion also failed on unmodified main. A separate local run including #289 and the test-only fix from #284 passed 719/719.

On December 2, the ordinary single-block CLI regression failed at discovery before the change. With 33 distinct loopback records it then reported one unavailable, fetched only that CID on retry, and made no content requests on the third run. The multi-block overflow check still stopped before receipt reads. All 703 production tests passed on Node 26.12.1 using the private temporary directory described below.

On December 1, a disposable local chain mined 33 transactions into one block. Discovery returned all 33 positions. Selecting the first and last saved one file and reported the other missing. After restoring the missing content, the same command fetched only that file. A third run made no content requests. A separate fixture moved the transaction to another block and confirmed the original selection fetched nothing. With Node 24.22.3, 85/85 focused tests and 704/704 production tests passed.

On November 29 the multi-chunk regression failed against the old range guard. With chunking in place, the production suite passed 698/698 using a private temporary directory. The regression checks adjacent boundaries, failure in the second chunk, and a cumulative retention overflow.

Check compatibility from the repository root with `git merge-tree --write-tree HEAD 1132e8671ab0e40226abcb822d3bbe290bc95447`. A clean merge prints only the tree ID and exits zero. On macOS the first full run passed 695/696: the gas-policy symlink test denied access to a system temporary-directory alias. Rerunning with `TMPDIR` set to an existing private, non-symlinked directory passed 696/696.

A mixed run must save good bytes and report the missing position. An explicit retry must fill the gap without downloading the first copy again. Wrong bytes, out-of-range receipts and conflicting local entries must never become successful writes. An oversized multi-block range must fail before partial processing.

## Idempotence and Recovery

Use the same range and directory to retry. Preserve conflicting files for manual inspection. Only trust a directory whose contents and parent path are controlled by the operator. A crash may leave a private `.ledger-save-` temporary file; inspect abandoned temporary files when no writer is active.

## Artifacts and Notes

Use `node node/production/src/retain-range.mjs FROM TO SETTINGS DIRECTORY` from the root. Exit zero means every returned candidate was retained or checked locally, including an empty result.

## Interfaces and Dependencies

Reuse production Node dependencies and operator-selected RPC and Kubo (IPFS content service) settings. No signing identity is needed. Validation uses only synthetic loopback fixtures and temporary files.

## Next feature — candidate when capacity permits

`ledger-range-block-observation-discovery-v1` (investigation): replaying the same transactions in different blocks produced identical range reports. The existing single-record verifier reports the block hash. Test whether saving its output alongside the archive suffices to investigate changes after a reorganization before extending the report.

## Candidates for investigation

`ledger-range-provider-limits-discovery-v1` (investigation): discovery splits large ranges into 1,024-block requests. The [discovery guide](../node/production/inbox-api.md#find-ledger-records-to-verify) still asks operators to split again when a provider refuses a smaller range. Reproduce a provider limit with a loopback fixture and check whether operators encounter it before changing request behavior. Keep the single scan deadline and never return partial results as complete.

`peer-outbox-interrupted-send-discovery-v1`: after the chosen-peer sender exits before printing its recovery path, can an operator identify the original job among several files without resending it? The [sender guide](../node/production/peers/send.md) directs them to `peer-outbox/` and `status SAVED_FILE`. Reproduce that sequence with synthetic jobs and a loopback inbox before proposing a change. Preserve the signed files. Do not expose the receiver's logs or use the synchronous direct API as a substitute for inbox status.
