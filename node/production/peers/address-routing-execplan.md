# Route peer publications by node address

## Purpose / Big Picture

A peer needs only the public node address and jobs URL to send an ordinary signed message. The receiving operator can keep the name of the existing queue. The peer directory and the operator view should no longer expose that name.

## Progress

- [x] 2026-12-18 18:12Z: Traced directory, signature, job storage, worker and Mycelium paths.
- [x] 2026-12-18 18:29Z: Derived destinations, checked both receivers and updated the directory and operator view.
- [x] 2026-12-18 18:35Z: Exercised delivery and recovery, documented compatibility and reviewed the diff.

- [x] 2026-12-18 18:54Z: Tested legacy status and retry against the new saved-file reader.

- [x] 2026-12-18 18:57Z: Checked both Ledger startup paths and documented the frozen report as the Mycelium upgrade signal.

## Surprises & Discoveries

The inbox accepted a queue named for another address at startup even though it rejected jobs signed for that name. The new configuration test first failed with `Missing expected exception`.

An IPFS-only queue can have an address-shaped name. The legacy fixture failed with `invalid_saved_job` when that name differed from the registry address.

The inbox stores the signed envelope as received but indexes it by the configured queue name and request ID. The worker independently verifies it. A sender-only change would fail at both checks. The first focused run also exposed an expiry fixture that re-signed a hardcoded name instead of the pinned destination. Both deadline fixtures now sign the actual saved target.

## Decision Log

2026-12-18 / Oya Gardener: Use the lowercase Ethereum address in the existing v1 signed target slot for new peer jobs. Keep local queue keys, exact retries and named local clients separate from peer discovery. This avoids a database migration or an unauthenticated lookup. Keep IPFS-only execution exact-match because it has no Ledger signer.

2026-12-18 / Oya Gardener: Version the local saved file separately from the signed request. Only v2 files require address equality because v1 queue names cannot identify the routing mode. Keep a v2 reader available during rollback.

2026-12-18 / Oya Gardener: Reject a conflicting lowercase address at Ledger startup so old queued jobs cannot consume retries. A job signed for the actual node could otherwise still enter the queue.

## Outcomes & Retrospective

The production suite passed again with startup checks. The worker test verifies no claim or Mycelium activity on mismatch. Report consumers must distinguish a public route from a private queue name when reading new day plans.

The sender follow-up passed all 773 production tests on Node 26, including byte-for-byte recovery and rejection of mismatched v2 recipients before HTTP. The integration results below are from the initial implementation.

All 773 production tests, 21 PostgreSQL checks and the packaged Docker test passed. The diagnostic sent two messages through a two-field registry and verified the exact content and recipient events on an isolated chain. The existing queue retained the original envelopes through restart. Named clients still work, but older senders need their old directory and a named IPFS-only installation cannot infer an address.

## Context and Orientation

Paths below are relative to `node/production`. `peers/testnet-directory.json` supplies public routes. `src/peers/send.mjs` signs before sending and saves the exact job for recovery. `src/inbox/protocol.mjs` checks the signature for HTTP admission and status. `src/inbox/processor.mjs` repeats verification before publishing to IPFS or spending Ledger gas. `src/inbox/store.mjs` owns the private queue. Mycelium is the scheduled peer sender.

## Plan of Work

First remove the name from public records, readers and the operator view. Derive the signed destination in `peerDestination`. Verify the Ledger address using the inbox execution settings and the worker signer, never the sender list. Then adapt `src/mycelium` and test that frozen work cannot be redirected. Update operator guidance for mixed versions.

## Concrete Steps

From the repository root with Node 24, run `npm --prefix node/production ci --ignore-scripts` and `node node/production/scripts/peer-directory.mjs list`. Check the public fields. Run `npm --prefix node/production test` for the production suite and `npm --prefix node/production run test:inbox` and `npm --prefix node/production run test:peers` for disposable PostgreSQL. With Foundry 1.5.1, build the isolated Ledger fixture using `(cd contracts && forge build src/Ledger.sol --root .)` and run `npm --prefix node/production run test:inbox:docker`. Expect two verified diagnostic messages on Anvil, the local Ethereum simulator. Inspect `git diff --check` and the complete diff.

## Validation and Acceptance

Use synthetic keys, loopback HTTP and simulated IPFS and Ledger transports. Verify signed destination, named queues, retries, wrong-address and unauthorized rejection, legacy files, daily checks and UI rendering. Expect successful publication only by the intended authorized receiver. Check that PostgreSQL retains the original signed payload under the local queue name.

## Idempotence and Recovery

Tests use temporary state. Upgrade both receiving roles together before using the new sender. Keep prior release and registry snapshots for rollback. Drain address jobs before downgrading. Preserve existing queue identities, signed files and day journals. Never issue a replacement just because delivery is uncertain.

## Artifacts and Notes

The directory helper shows `nodeAddress`, `url` and optional `mycelium`. The stored request still has a signed `target`.

## Interfaces and Dependencies

Use Node.js 24, npm, Python 3, Docker Compose and Foundry. The packaged fixture uses the pinned PostgreSQL, Kubo, Caddy and Foundry images. No production credentials, live RPC or funded accounts are needed. `signJob` retains its v1 encoding. The two public requests are `POST /v1/jobs` and `POST /v1/status`.
