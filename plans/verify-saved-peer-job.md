# Verify a peer’s reported Ledger publication from the saved job

Feature ID: `verify-saved-peer-job-v1`. Maintain this ExecPlan according to `PLANS.md`.

## Purpose / Big Picture

With `peer-verified-backup-v1`, the sender can keep the exact signed message during a saved-job check, even if the provider goes offline before a second download.

After sending a message to another node, an operator can check whether that node logged the expected signed bytes without submitting the message again. Extend the chosen-peer `status` command to accept `--checklogs EVIDENCE_SETTINGS`. Show the receiver’s answer separately from what the operator’s chosen Ethereum and IPFS services can verify. This supports the inter-node check discussed in [#282](https://github.com/oyaprotocol/oya-commitments/pull/282#issuecomment-7446385741).

## Progress

- [x] 2026-12-06 01:05Z: Compared the existing status, finite diagnostic and independent Ledger verifier. The CLI cannot run the diagnostic's exact-content check on an earlier saved job.
- [x] 2026-12-06 01:11Z: Implemented and validated the saved-job check and failure cases. All 169 focused tests passed on Node 24.22.3.
- [x] 2026-12-06 01:17Z: Rebuilt the runtime image and passed its four new CLI tests with external networking disabled. The independent bundle-test repair also passed in a combined local trial.
- [x] 2026-12-31 03:36Z: Reviewed a prior trial where status verified the first download and a separate save could not retrieve it again.
- [x] 2026-12-31 03:43Z: Added explicit backups and checked interrupted saves, rollback and the runtime image.

## Surprises & Discoveries

A failed directory sync can leave a complete file. Killing a local check just after the final link also left a readable copy. A retry must check a collision rather than assume success or overwrite it.

The finite diagnostic already knows how to find an event without a log index. It supplies the transaction hash, expected recipient, content identifier (CID) and digest of the signed message in the publisher’s field order. Its `--execute` command creates a new job, so it is not a recovery path for an earlier send.

## Decision Log

2026-12-31 / Oya Gardener: Keep the first verified bytes only when asked. The standalone verifier already saves a known Ledger event, but starting from a saved job would otherwise require a second download. A local copy is useful for recovery, not evidence of continued service by a peer ([Q031](../docs/gardener-dialogue.md#q031)).

2026-12-06 / Oya Gardener: Extend `status` rather than adding a new kind of job or asking the sender to inspect receiver logs. Use the existing node-address and saved job format and the existing verifier. Request identity and the meaning of repeated publication are separate decisions; see [dialogue Q028](../docs/gardener-dialogue.md#q028).

## Outcomes & Retrospective

The backup took one content read after a lost reply. The production suite passed 857 tests on Node 24.22.2. Six status tests passed inside the runtime image with external networking disabled. Local interruption trials with v1 and v2 requests confirmed that the previous verifier could check the file offline.

After a simulated lost acknowledgement, the checked status made one inbox status query, no new submission and no changes to the saved file. It verified the expected event and bytes. Pending status skipped provider reads; missing bytes, different signed content and unsupported CID binding did not pass. On Node 24.22.3 the full production suite passed 721/722. The same extracted-viewer assertion failed on the unchanged base (717/718). A separate local trial with the test-only repair in [#284](https://github.com/oyaprotocol/oya-commitments/pull/284) passed 722/722. That repair is not part of this feature.

## Context and Orientation

`node/production/src/peers/send.mjs` opens the saved destination and validates the two original signatures. `src/peers/test-loop.mjs` under the same package checks new diagnostic jobs. `src/ledger-evidence.mjs` checks the configured chain, the successful transaction receipt and a matching Ledger event, the block identity, and bytes fetched from IPFS. Use a trusted recovery file: its routing metadata is not signed.

## Plan of Work

For `peer-verified-backup-v1`, extend `node/production/src/peers/client.mjs` with an explicit `--save PRIVATE_DIR` after `--checklogs EVIDENCE_SETTINGS`. Reuse `verifyLedgerSnapshot` and `saveContent` in the production package. Keep the publication verdict separate from the local copy. Keep the ordinary check and scheduled callers read-only.

Validate the explicit evidence configuration before contacting the peer. Query the original inbox once using the same validated in-memory job that supplies the expected message. Only a well-formed `logged` reply starts independent reads. Share the exact-content check with the finite diagnostic. Retain ordinary status behavior and the existing bounded transports.

## Concrete Steps

From the repository root with Node.js 24 and Python 3:

    npm --prefix node/production ci --ignore-scripts --no-audit --no-fund
    node --test node/production/test/peer-test-loop.test.mjs node/production/test/ledger-evidence.test.mjs node/production/test/peer-send.test.mjs node/production/test/peer-send-local.test.mjs node/production/test/publish-image.test.mjs
    npm --prefix node/production test
    git diff --check

The focused tests use a loopback inbox and controlled Ethereum and IPFS responses. No deployed node, signing credential or testnet transaction is needed.

## Validation and Acceptance

From the repository root, run `node --test --test-name-pattern="status --checklogs|status requires an explicit" node/production/test/peer-test-loop.test.mjs`. Check for a single download, exact message bytes, owner-only creation, no replacement and no save on unverified evidence.

The checked status must make one status query and zero job submissions. A logged job passes only with one matching event from the expected node and the exact saved signed bytes bound to a raw CID. Check missing or contradictory evidence, non-raw CIDs, pending jobs, bad local inputs and preserved recovery files. The CLI must return nonzero whenever independent verification is not completed.

## Idempotence and Recovery

After interruption or `save_failed`, follow the [recovery guide](../node/production/peers/send.md#keep-a-copy-during-the-check). If the verified copy is missing, rebuild it from the saved job. Check the existing or rebuilt copy offline with the original CID and signer. `already_saved` confirms a readable match, not a fresh sync. A retry checks the peer and providers again. On rollback drop `--save PRIVATE_DIR` to use read-only status. Both versions read the same requests and signed message files.

Repeat the same status command and keep the original file. A missing or unauthorized status and a provider failure leave publication unknown. Matching evidence is not proof that this outer request caused the event, that the block is final, or that the recipient still stores the bytes.

## Artifacts and Notes

See the [chosen-peer sender guide](../node/production/peers/send.md) for input formats, routing and results.

## Interfaces and Dependencies

Use the saved job from `send` and the operator's explicit existing Ledger evidence settings. No new dependency, endpoint, worker credential or database state.

## Next feature — candidate when capacity permits

`ledger-range-block-evidence-v1`: distinguish which block and publisher support each archived event when several share one file. After [#368](https://github.com/oyaprotocol/oya-commitments/pull/368) settles, reconcile its receipt checks in `node/production/src/retain-range.mjs` and the discovery and evidence readers. Test changed blocks, mixed receipts, interrupted scans and offline reuse in `node/production/test/ledger-evidence.test.mjs`. Report conflicts before fetching or trusting a file. Preserve existing copies. Estimate under 600 changed code and test lines.

## Separate proposal

`receiver-duplicate-delivery-discovery-v1` ([retry discussion](https://github.com/oyaprotocol/oya-commitments/pull/263#issuecomment-7355279464)): Is the durable inbox’s signed request ID enough for retry-safe delivery, or does the direct endpoint need its own retry ID to distinguish retries from intentional repeat sends?
