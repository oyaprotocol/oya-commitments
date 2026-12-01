# Inspect direct Ledger transactions in one mined block

## Purpose / Big Picture

From local node health, choose **Inspect direct transactions**, enter a block number (or leave it blank for the latest), and see which transactions were sent directly to the selected Ledger and whether they succeeded. A failed transaction may be invisible in a search for emitted events. This is the direct-transaction part of the [operator request](https://github.com/oyaprotocol/oya-commitments/pull/236#issuecomment-7146765891), alongside the [local viewer](local-node-status-view.md).

## Progress

- [x] 2026-12-01 20:35Z: Reproduced the missing failed transaction with the repository’s Ledger and forwarding test contract on a disposable local chain. Measured four kinds of block.
- [x] 2026-12-01 20:59Z: Exercised the block inspector against four locally mined blocks. Submitting the real browser form showed the direct success and failure. The table fits a 390-pixel viewport.
- [x] 2026-12-01 21:02Z: The extracted bundle served the picker with no installed packages. Node 24.22.2 passed all 700 baseline tests and all 704 feature tests. A local merge of all five open changes passed 713/713.

## Surprises & Discoveries

A four-transaction block had two direct Ledger transactions and two Ledger events, but they were **not the same two transactions**. The direct success and forwarded call emitted events. The failed direct call and unrelated transfer did not.

## Decision Log

2026-12-01 / Oya Gardener: Inspect one block chosen by the operator. Fetch the block’s transaction hashes, then the execution receipts (the chain’s reports of transaction outcomes) by block hash. This avoids downloading every transaction’s input or making one request per transaction. Do not poll for blocks while watching health. A block identified by hash can still leave the canonical chain. The selector needs an explicit same-origin or user-initiated browser navigation before it uses the private read endpoint.

## Outcomes & Retrospective

The mined fixture established that an event list cannot answer the direct-transaction question. The inspector reports an unavailable observation, not an empty table, when it cannot account for the whole block. Independent review identified two cases now covered by regression tests: a supposedly empty block with a nonempty root, and a malformed receipt for an unrelated transaction. See [the rendered local example](../docs/images/direct-ledger-transactions.png).

## Context and Orientation

`contracts/src/Ledger.sol` emits `Log` only when `log(string)` executes successfully. `contracts/test/Ledger.t.sol` also exercises a call forwarded by another contract. The Ethereum [block methods](https://github.com/ethereum/execution-apis/blob/32fae20be73cdecc8881559682f533ec371e17d3/src/eth/block.yaml) return block data and receipts. [Receipt status](https://eips.ethereum.org/EIPS/eip-658) reports the top-level execution outcome. These are observations from the configured endpoint, not independent proofs of inclusion. The receipt’s `to` is the top-level recipient, not every contract touched during execution.

## Plan of Work

Extend `node/production/scripts/operator-view.mjs` with a block picker. Use the private profile and bounded read transport already used for native balance. Check the configured chain first. Match every receipt’s block identity, index and transaction hash against the selected block before reporting direct transactions. Package the host module with the existing viewer and strict upgrade allowlist.

## Concrete Steps

From the repository root with Node.js 24, install dependencies with `npm --prefix node/production ci`. Run `node --test node/production/test/operator-block-view.test.mjs` and `npm --prefix node/production test`. To inspect a block on an approved read endpoint, launch `node node/production/scripts/operator-view.mjs --profile "$OYA_LOCAL_DIR/operator.json"` and open the printed local address. See [the operator guide](../node/production/operator-status.md).

## Validation and Acceptance

A mixed block must show the successful and failed direct calls, but not the forwarded one. Wrong-chain, unavailable, oversized and inconsistent replies must never say there were no matches. Opening the selection form, watching health, or selecting IPFS-only mode must do no chain work. Check the same interface from an extracted release fixture without installed packages.

## Idempotence and Recovery

Inspections read one block, do not sign, and do not change the node. Choose the block again after a provider failure. Record the displayed block hash when comparing results across a chain reorganization.

## Artifacts and Notes

Local Anvil JSON-RPC reply sizes in bytes, including the envelope. These are reproducible workload examples rather than estimates of typical network traffic:

| Block | Full transactions | Transaction hashes | All receipts |
| --- | ---: | ---: | ---: |
| Direct success, direct failure, forwarded call, unrelated transfer | 4,377 | 2,033 | 5,581 |
| Empty | 1,754 | 1,754 | 36 |
| 100 unrelated empty-input transactions | 55,831 | 8,659 | 101,167 |
| One unrelated transaction with 32 KiB of input | 67,835 | 1,828 | 1,048 |

## Interfaces and Dependencies

The existing host RPC URL and optional read authorization stay server-side. The endpoint must support `eth_chainId`, `eth_getBlockByNumber` and, for a nonempty block, `eth_getBlockReceipts` by hash. Bound each inspection to five seconds. Allow 64 KiB each for chain and block replies, and 1 MiB for the receipt list. A provider that lacks the method does not trigger a fallback scan.

## Next feature — candidate when capacity permits

`retained-raw-block-recovery-v1` (discovery): an operator can verify a saved file against a trusted raw content identifier (CID), but that does not make the bytes retrievable from a fresh IPFS node. Following dialogue Q022 and Q031, exercise `--check-saved` and the existing Kubo import tools with one retained file and a disposable offline repository. Does the original CID retrieve exactly those bytes after a restart? Compare that path with the existing full backup restore before proposing a new command. Do not advertise content, change a real pin, or treat the result as evidence of past availability.
