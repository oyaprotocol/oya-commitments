# Show incoming Ledger history in the local viewer

## Purpose / Big Picture

List up to ten recent direct transactions to the configured Ledger. Open any transaction on Etherscan for details.

## Progress

- [x] 2026-12-03 13:44Z: Verified the review request and public index endpoints.
- [x] 2026-12-03 13:50Z: Replaced the block picker, updated the release bundle and upgrade allowlist, and validated the viewer and production suite.

## Surprises & Discoveries

Blockscout, a public transaction index, returns a page of up to 50 records. Pending records can have a null block number. Only a hash and recipient are needed here. The Sepolia Ledger page also included its own deployment with no recipient. Skip that record when the created contract matches the Ledger.

## Decision Log

2026-12-03 / Hermes: Read one recipient-filtered index page instead of scanning blocks. This finds calls to quiet Ledgers with one request. Ask before disclosing the public Ledger address to a third party.

## Outcomes & Retrospective

The local Chromium viewer loaded one direct incoming transaction for the public Sepolia Ledger and linked to its Sepolia Etherscan detail page. Both supported index hosts also returned ten capped links for a busy public address. All 705 production tests passed on Node 26.12.1 using a non-symlink temporary directory; the default macOS temporary path tripped the separate gas-policy permission test.

## Context and Orientation

`node/production/scripts/operator-view.mjs` serves local health. Replace its single-block form and receipt reader with `operator-history-view.mjs`. The profile supplies the chain and public Ledger address. Only the balance command needs the private RPC settings.

## Plan of Work

Render a disclosure before any lookup. On submission, request one bounded page, validate recipients and hashes, and link only to the selected chain’s Etherscan. Replace the block module in the release bundle and upgrade allowlist.

## Concrete Steps

From the root, run `npm --prefix node/production ci`, `node --test node/production/test/operator-history-view.test.mjs`, then `npm --prefix node/production test`. The packaging test exercises the extracted viewer.

## Validation and Acceptance

Exercise populated, capped, empty, invalid and unavailable results with local fixtures. Verify unsupported configurations and unapproved navigation cannot trigger a lookup.

## Idempotence and Recovery

Lookups are read-only. Return to the disclosure and retry after an index failure. Never fall back to a private RPC or report failed reads as empty.

## Artifacts and Notes

See the [rendered Sepolia result](../docs/images/direct-ledger-transactions.png) and the operator steps in `node/production/operator-status.md`.

## Interfaces and Dependencies

Node.js built-ins only. Ethereum and Sepolia use fixed Blockscout hosts for address history and separate Etherscan hosts for transaction details. Tests inject a fetch implementation and require no explorer key.
