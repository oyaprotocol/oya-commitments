# Watch the selected node’s health locally

## Purpose / Big Picture

Open a page on the operator’s device and see whether the selected worker or direct node is healthy now. This delivers the node-status part of the maintainer’s request in #236, distinguished from speculative dashboards in #248.

## Progress

- [x] 2026-11-25 05:37Z: Traced the installed operator profile, validated status and bundle allowlist.
- [x] 2026-11-25 05:40Z: Implemented and packaged the page. The focused suite passed 22 tests and the full production suite passed 697 on Node 24.

- [x] 2026-11-27: Clarified the role and inbox queue, presented health checks in a table, and refreshed the browser screenshot. All 697 production tests passed.

- [x] 2026-12-01 18:34Z: Reconciled the manual logs view onto the merged range reader. Before changes, 700 production tests passed on Node 24.

- [x] 2026-12-01 18:37Z: All 705 production tests passed on Node 24.22.3. Captured the rendered page with a loopback RPC fixture.

- [x] 2026-12-02 19:08Z: Updated the operator guide for the indexed viewer and removed the obsolete range-scan screenshot. Four index-reader fixture tests passed.
- [x] 2026-12-02: Applied the review fixes and captured the indexed page with synthetic data. All 710 production tests passed on Node 24.22.3 (zero skipped), including viewer and extracted-bundle integration. Installed dependencies with `npm ci --offline` in `node/production` and used a realpath-resolved `TMPDIR`.

## Surprises & Discoveries

Blockscout matches the requested topic in any of four slots, but only a match in the first slot identifies the event. Validate each row, including its position relative to the preceding unfiltered row, before selecting events.

The index can return a continuation even when its first page has fewer than 32 events. The viewer labels those rows partial rather than treating them as the entire history.

Discovery already validated event positions but its CLI deliberately drops the block number. Sharing the validator preserves that CLI format without bringing ethers or the evidence reader into the host bundle.

`operatorStatus` already distinguishes failure to reach the endpoint from a node reporting that it stopped. Reusing this result preserves that distinction.

## Decision Log

2026-11-25 / Gardener: Use server-rendered HTML with timed reload. This needs neither a browser script nor another data API. Only the validated status projection belongs on the page. The checkout’s worker peer configuration is not a canonical GitHub network roster.

2026-12-01 / Gardener: Use 12 blocks as a reversible display choice, not a retention rule (dialogue Q024). Keep logs on a manually opened page with a separate 30-second cache so watching health never polls RPC.

2026-12-02 / Hermes: Replace the fixed block window with one bounded Blockscout page so quiet Ledgers can show events across widely separated blocks. Replace the RPC screenshot with the actual indexed page using a local fixture. Explain the external lookup beside the health-page link, before the operator opens it.

## Outcomes & Retrospective

The indexed page keeps the validated newest-first order. With a continuation and zero matches it says “No matches on this page” rather than implying exhaustion. The screenshot in the operator guide shows the partial-page label, separate same-transaction events and the refresh interval. Fixture tests covered sparse blocks, multiple events in one block, partial pages and unavailable results without contacting a live index. The following results describe the earlier health and RPC milestones.

The HTTP integration test saw the real worker health handler change from retrying to idle on the next refresh. Simultaneous page reads shared one health check. Release tests verified the bundle and its strict upgrade allowlist. The extracted viewer served the logs page without a checkout or installed packages. After a wrong-chain reply, the same viewer recovered on reload after the 30-second cache expired, displaying 32 of 33 events. Validation used local processes, not a deployed node.

## Context and Orientation

`node/production/scripts/operator-profile.mjs` selects public settings from a private operator profile. Its sibling `operator-status.mjs` reads `/healthz` and checks role, identity, state and worker freshness. These are host tools independent of Docker and runtime secrets. The [direct-transaction milestone](inspect-direct-ledger-transactions.md) extends this viewer with an on-demand list of recent incoming Ledger transactions.

## Plan of Work

Add a loopback-only viewer beside those scripts. Include it in release packaging and the upgrade helper’s allowed files. Document launch and shutdown in the status guide.

## Concrete Steps

From the repository root run `node node/production/scripts/operator-view.mjs --profile "$OYA_LOCAL_DIR/operator.json"`. Open the printed URL. A running node should show its status and the time of the check.

## Validation and Acceptance

From the repository root, run `node --test node/production/test/latest-indexed-ledger-events.test.mjs node/production/test/operator-view.test.mjs node/production/test/publish-image.test.mjs`, then `npm --prefix node/production test`. Exercise state transitions with local health responses. Check that arbitrary health fields never reach the page and rejected requests never touch the node.

## Idempotence and Recovery

Ctrl-C stops the listener. Restart to load a different profile. Neither operation changes the node.

## Artifacts and Notes

The observed time is local, not a Ledger block timestamp. No test needs a live deployment or account.

## Interfaces and Dependencies

Node.js built-ins, the existing operator profile and its loopback health endpoint. No package additions.

## Superseded RPC range milestone — `operator-view-recent-ledger-logs-v1`

On December 1, the viewer scanned 12 blocks on manual request. Its loopback RPC fixture verified caching, wrong-chain handling and separate rows for events in the same transaction.

## Indexed Ledger logs milestone

Open **Recent Ledger logs** from health. `node/production/src/ledger-log-positions.mjs` reads one credential-free, topic-filtered page from the fixed Blockscout origin for Ethereum mainnet or Sepolia. `node/production/scripts/operator-view.mjs` shows the selected chain and Ledger and at most 32 positions, newest first. The logs page reloads every 30 seconds with a separate shared cache. Health refreshes do not contact the index. Unsupported chains and failed reads show unknown, while a valid empty page shows no matches. IPFS-only profiles skip the lookup.

## Previous next-feature proposal — registry viewer (delivered)

`operator-view-node-registry-v1` proposed comparing the selected node with the published roster. PR #261 delivered that comparison for the public testnet address book. From health, choose **View public registry** to see whether the selected address is listed. A listing supplies routing information, not proof of membership or liveness. See the [operator guide](../node/production/operator-status.md#compare-the-selected-address-with-the-testnet-registry).
