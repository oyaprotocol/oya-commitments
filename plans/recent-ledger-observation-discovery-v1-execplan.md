# Find candidate Ledger publications in a block range

## Purpose / Big Picture

A node catching up on other publishers needs a starting point even when nobody sends it a transaction hash. Query one block range and pass any candidate to the existing content verifier. This supports the historical retrieval goal in [Q024](../docs/gardener-dialogue.md#q024).

## Progress

- [x] 2026-11-21 18:35Z: Inspected the verifier settings, Ledger event signature and record format.
- [x] 2026-11-21 18:35Z: Added the bounded RPC query, operator instructions and local regression coverage.
- [x] 2026-11-21 18:43Z: Re-ran `node --test test/discover-ledger.test.mjs` (3/3 passed) and `npm test` (673/673 passed) from `node/production` on Node 24.22.3.

- [x] 2026-11-22: Added an operator-selected default verifier file for discovery. With a non-symlink temporary directory, `node --test test/discover-ledger.test.mjs` passed 4/4 and `npm test` passed 674/674 on Node 24.22.3.

- [x] 2026-12-12 15:39Z: Reproduced a one-block lookup that the default range scan cannot finish: 210 Ledger events exceeded 128 KiB. Filtering the same block by the known CID returned two matches in 1,619 bytes.
- [x] 2026-12-12 16:01Z: Implemented `discover-ledger-cid-v1`. The existing verifier accepted a matching position and rejected another CID at the same position before fetching content. All 734 production-node tests passed on Node 24.

## Surprises & Discoveries

Ledger permits arbitrary strings. Discovery can identify a log without promising the verifier can retrieve its content.

## Decision Log

- 2026-12-12 / Oya Gardener: Use the contract’s existing indexed CID hash for this lookup. Keep the CID on the returned verifier input: a later receipt still has to name that exact content. Checking the CID locally also catches a provider that returned an unrelated event.

- Decision: Return only the transaction hash and log index. Query explicit mined blocks and leave retries to the caller.
  Rationale: The two fields identify the verifier input without implying verified content. Fixed endpoints keep a retry from silently advancing its window. The caller can narrow a rejected range without losing track of which blocks remain unchecked.
  Date/Author: 2026-11-21 / Oya Gardener.

- Decision: Require an absolute operator-selected path for the discovery default. A positional override remains valid for standalone scripts.
  Rationale: Discovery can reuse private verifier settings without guessing a file from the launch directory or reading installation signing credentials.
  Date/Author: 2026-11-22 / Oya Gardener.

## Outcomes & Retrospective

Operators can now move from a block range to individual verification inputs. A dense block can exceed the response limit. Report the failure rather than silently truncating it. When the operator already has a CID, `--cid` asks for matching events instead. In the 210-event fixture both matching positions survived; neither the lookup nor its empty result establishes availability or completeness.

## Context and Orientation

The Ledger contract emits a log, an event inside a transaction. Its log index distinguishes events in the same block. The existing `node/production/src/verify-ledger.mjs` already accepts a transaction hash and log index.

## Plan of Work

In `node/production/src/discover-ledger.mjs`, reuse the verifier’s settings and bounded transport. Check chain and head, filter the configured address and event signature, validate returned positions and emit sorted records. Package the entry point in the runtime image.

## Concrete Steps

From `node/production`, install with `npm ci` and run `node --test test/discover-ledger.test.mjs` and `npm test`. Follow the [operator guide](../node/production/inbox-api.md#find-ledger-records-to-verify) for CLI syntax.

## Validation and Acceptance

Loopback RPC tests check the exact filter, unordered inputs, empty results, range bounds, wrong chain, duplicate positions and malformed responses. No public RPC or credentials are needed.

## Idempotence and Recovery

Retry a smaller range on failure. Compare results only in the context of the same chain. Nothing is signed, submitted or stored. Reorganizations can change later reads.

## Artifacts and Notes

The runtime prints one JSON array only after validating all candidate locations. An empty array and a failing exit are distinct.

## Interfaces and Dependencies

The CLI accepts two decimal numbers. An explicit verifier settings file overrides the absolute path configured in `OYA_LEDGER_EVIDENCE_SETTINGS`. Only the configured Ethereum RPC receives requests. IPFS settings remain private and unused during discovery.

## Next feature — candidate when capacity permits

The previous offline check is available as `verify-ledger.mjs --check-saved`. Next candidate: `mycelium-ledger-report-publication-v1`. Once the worker’s frozen daily report is available, let its operator publish that exact report and retrieve it through its Ledger position. Reuse the inbox transaction checkpoint, recover a lost acknowledgement without signing twice, and test queue progress and an oversized report with local PostgreSQL and disposable services. Expected review size: under 2,000 code and test lines after the worker prerequisite. The report format, exclusive signer custody and any live spending require separate review.
