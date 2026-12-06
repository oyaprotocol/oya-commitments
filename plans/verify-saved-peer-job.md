# Verify a peer’s reported Ledger publication from the saved job

Feature ID: `verify-saved-peer-job-v1`. Maintain this ExecPlan according to `PLANS.md`.

## Purpose / Big Picture

After sending a message to another node, an operator can check whether that node logged the expected signed bytes without submitting the message again. Extend the chosen-peer `status` command to accept `--verify EVIDENCE_SETTINGS`. Show the receiver’s answer separately from what the operator’s chosen Ethereum and IPFS services can verify. This supports the inter-node check discussed in [#282](https://github.com/oyaprotocol/oya-commitments/pull/282#issuecomment-7446385741).

## Progress

- [x] 2026-12-06 01:05Z: Compared the existing status, finite diagnostic and independent Ledger verifier. The CLI cannot run the diagnostic's exact-content check on an earlier saved job.
- [x] 2026-12-06 01:11Z: Implemented and validated the saved-job check and failure cases. All 169 focused tests passed on Node 24.22.3.
- [x] 2026-12-06 01:17Z: Rebuilt the runtime image and passed its four new CLI tests with external networking disabled. The independent bundle-test repair also passed in a combined local trial.

## Surprises & Discoveries

The finite diagnostic already knows how to find an event without a log index. It supplies the transaction hash, expected recipient, content identifier (CID) and digest of the signed message in the publisher’s field order. Its `--execute` command creates a new job, so it is not a recovery path for an earlier send.

## Decision Log

2026-12-06 / Oya Gardener: Extend `status` rather than adding a new kind of job or asking the sender to inspect receiver logs. Use the existing node-address and saved job format and the existing verifier. Request identity and the meaning of repeated publication are separate decisions; see [dialogue Q028](../docs/gardener-dialogue.md#q028).

## Outcomes & Retrospective

After a simulated lost acknowledgement, the checked status made one inbox status query, no new submission and no changes to the saved file. It verified the expected event and bytes. Pending status skipped provider reads; missing bytes, different signed content and unsupported CID binding did not pass. On Node 24.22.3 the full production suite passed 721/722. The same extracted-viewer assertion failed on the unchanged base (717/718). A separate local trial with the test-only repair in [#284](https://github.com/oyaprotocol/oya-commitments/pull/284) passed 722/722. That repair is not part of this feature.

## Context and Orientation

`node/production/src/peers/send.mjs` opens the saved destination and validates the two original signatures. `src/peers/test-loop.mjs` under the same package checks new diagnostic jobs. `src/ledger-evidence.mjs` checks the configured chain, the successful transaction receipt and a matching Ledger event, the block identity, and bytes fetched from IPFS. Use a trusted recovery file: its routing metadata is not signed.

## Plan of Work

Validate the explicit evidence configuration before contacting the peer. Query the original inbox once using the same validated in-memory job that supplies the expected message. Only a well-formed `logged` reply starts independent reads. Share the exact-content check with the finite diagnostic. Retain ordinary status behavior and the existing bounded transports.

## Concrete Steps

From the repository root with Node.js 24 and Python 3:

    npm --prefix node/production ci --ignore-scripts --no-audit --no-fund
    node --test node/production/test/peer-test-loop.test.mjs node/production/test/ledger-evidence.test.mjs node/production/test/peer-send.test.mjs node/production/test/peer-send-local.test.mjs
    npm --prefix node/production test
    git diff --check

The focused tests use a loopback inbox and controlled Ethereum and IPFS responses. No deployed node, signing credential or testnet transaction is needed.

## Validation and Acceptance

The checked status must make one status query and zero job submissions. A logged job passes only with one matching event from the expected node and the exact saved signed bytes bound to a raw CID. Check missing or contradictory evidence, non-raw CIDs, pending jobs, bad local inputs and preserved recovery files. The CLI must return nonzero whenever independent verification is not completed.

## Idempotence and Recovery

Repeat the same status command and keep the original file. A missing or unauthorized status and a provider failure leave publication unknown. Matching evidence is not proof that this outer request caused the event, that the block is final, or that the recipient still stores the bytes.

## Artifacts and Notes

See the [chosen-peer sender guide](../node/production/peers/send.md) for input formats, routing and results.

## Interfaces and Dependencies

Use the saved job from `send` and the operator's explicit existing Ledger evidence settings. No new dependency, endpoint, worker credential or database state.

## Next feature — candidate when capacity permits

`receiver-duplicate-delivery-discovery-v1`: The durable inbox distinguishes a retry by signed request ID. The synchronous direct endpoint has no such identifier. [#263](https://github.com/oyaprotocol/oya-commitments/pull/263#issuecomment-7355279464) asks receivers to handle retries; the [direct-handler plan](production-node-direct-handler-execplan.md) treats completed repeated messages as independent. Before changing either contract, establish whether retry-safe senders should use the existing durable inbox or whether the direct API also needs an explicit retry ID. The isolated PostgreSQL 17 check saw one row and one IPFS upload call for three deliveries of the same saved job. A new signed request ID with identical inner bytes produced a second row and upload. The direct-handler regression instead produced two simulated transactions for two completed submissions. Preserve intentional independent sends. A content-wide duplicate rule would change their meaning.
