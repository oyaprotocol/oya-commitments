# Check testnet node logs with Mycelium

## Purpose / Big Picture

Once a day, an operator can look up one Mycelium log on the testnet Ledger and see which nodes published and logged the messages Mycelium sent them. Each validated node log is identified by its transaction hash. Other nodes and the frontend can use this report later.

## Progress

- [x] 2026-12-07: Identified the existing send, evidence and logging helpers.
- [x] 2026-12-07 04:18Z: The bundled registry helper identifies designated senders without a key. The directory reader, chosen-peer sender and inbox/worker snapshot reader reject non-boolean markers.
- [ ] Designate the first host through registry review after its operator agrees. Wire the opted-in check into the active node and send one message per listed node.
- [x] 2026-12-07 04:27Z: `src/mycelium/check.mjs` verifies one observation for each original saved request. Three loopback receivers produced one validated hash. A publication without a log and a real log for other bytes stayed out of the list. A fixture recovered the single report through the reporter’s Ledger entry.
- [ ] Journal the UTC run, retries of status reads, and frozen report. Connect the single transaction writer and run the installed-overlay smoke test.

## Context and Orientation

The Mycelium check is deterministic and runs inside an active production node. Initially one node will run it. Each participating node publishes its own daily report. The registry is `node/production/peers/testnet-directory.json`. IPFS stores published bytes under a content identifier (CID). The Ledger records who logged a CID onchain.

## Plan of Work

1. Add an optional boolean `mycelium` to each official registry entry. Only `mycelium: true` designates that entry’s `nodeAddress` as a Mycelium node. An omitted or false value does not designate it. Reject non-boolean values. Operators who want to receive probes allowlist the designated node’s signing address on both inbox and worker. They need not grant every registered node permission to publish or spend gas.
2. Build the Mycelium check as an opt-in task inside the active production node in `node/production/src/mycelium/`. The image build copies only allowlisted runtime files; `.dockerignore` must include the check. Start the daily scheduler from the existing `node/production/src/main.mjs` lifecycle after the node is listening. On shutdown cancel outstanding polls and drain checkpoint writes before closing. Keep the normal node entrypoint. Add an opt-in Compose overlay in `node/production/docker/` to configure the existing node service. Include the overlay and its operator instructions in the bundle built by `node/production/scripts/publish-image.sh`. Mount the signer secret and configuration read-only and give the non-root service a writable persistent volume for its journal. Refuse to send unless the configured signer matches a `nodeAddress` marked `mycelium: true` in the official registry. The service resumes an unfinished day on startup and starts one run per UTC day. Snapshot the roster and use `sendToPeer` in `node/production/src/peers/send.mjs` to save and send one distinct signed request per listed node, including the host.
3. Admission is not completion. Before sending, journal the UTC run date, a 30-second poll interval and an absolute cutoff one hour after run start. Query status with the saved request, recording the next poll time and last observation. Keep polling queued, processing, published or temporarily unreachable requests until the cutoff. Bound each call by the remaining time. On restart use the same requests and cutoff, not a fresh hour. When a receiver reports “logged,” use `verifyPeerPublication` and its `verifyLedgerEvidence` checks to match the published bytes and verify the intended node logged that CID on the configured Ledger. Distinguish failed or expired jobs, contradictory evidence, and evidence still unavailable at cutoff. None supplies a validated hash.
4. Publish one daily report to IPFS. List each node and the transaction hash of each node log validated for that day. Mark missing or invalid evidence separately so readers can distinguish it from success. Post the report CID to the Ledger with `logCheckpointedCid` in `node/production/src/inbox/processor.mjs`, just like an ordinary log.

## Concrete Steps

Before release, from the repository root with Node 24, run `npm ci --prefix node/production`, `node --test node/production/test/mycelium.test.mjs` (the new fixture suite), and `npm test --prefix node/production`. In an isolated release smoke test, start the bundled overlay using the locally built production image, fixture endpoints and a disposable signer. Confirm the node is serving health requests while the scheduler runs. Recreate the node with its journal volume intact while a probe is queued. Let that probe finish before cutoff and leave another unfinished through cutoff. Expect one report, the delayed node’s verified hash, and a timeout for the unfinished node. Run this test without mounting the source checkout. The installed daily service validates actual probe evidence with the shipped helpers, not the development test suite.

## Validation and Acceptance

Test directory parsing with an omitted field, false, true and the invalid string `"true"`. Accept two distinct entries marked true. Verify a locally enabled but unmarked signer cannot send. Give the Mycelium check three local fixture nodes. Have one publish and log the correct message, one publish without logging, and one log a different message. All three receive a probe. Only the first transaction hash belongs in the validated list. Retrieve the report through its Ledger CID and compare it with those outcomes. Repeat after a simulated restart: expect no duplicate sends or daily log. Run the production suite and the new fixture tests before proposing implementation.

## Idempotence and Recovery

Save the date, roster, send attempts and report transaction checkpoint before retrying. Resume from saved requests and look up uncertain transactions before sending anything again. If evidence is unavailable, record that rather than guessing.

## Interfaces and Dependencies

The fixture needs local inbox, IPFS and chain test doubles. Live operation needs an operator-approved testnet signer and gas budget. Each designated sender issues at most one probe per receiver per day.

## Surprises & Discoveries

An operator used to have to inspect the full address book by hand. The previous `list` accepted the string `"true"`; the new lookup rejects it before emitting any addresses.

`verifyPeerPublication` already takes the saved request, reported CID and transaction hash. The check can reuse the sender’s checks instead of trusting a status response.

## Decision Log

2026-12-07 / Oya Gardener: Land the read-only identity lookup independently. `peer-directory.mjs mycelium [FILE]` lists the addresses a receiver can explicitly allow on its inbox and worker. Keep the existing all-members opt-in separate. The first live designation is an operator decision.

2026-12-07 / Oya Gardener: Use the optional boolean on the existing node identity rather than introducing a second signing address. Receivers and report readers can identify each designated node even when several run the check. Leave frontend display and downstream use for a separate change.

2026-12-07 / Oya Gardener: Plan Mycelium in the production node, as requested in review, so the same image ships and runs the daily service. Keep the plan, implementation, fixtures and operator instructions inside `node/production/`. Before implementation, record the production-specific locality guidance in this directory for human and automated contributors.

## Artifacts and Notes

The public artifact is the daily report. Its Ledger transaction points to the report CID; the hashes inside identify the individual node transactions it validated.

## Outcomes & Retrospective

From the repository or extracted bundle root, run `node node/production/scripts/peer-directory.mjs mycelium`. An unmarked snapshot prints `[]` with exit 0. The lookup needs no signer, network or installed dependencies. For the schema and grant boundary see [the peer guide](peers/README.md#identify-mycelium-senders).

`createMyceliumCheck({day, roster, sender, settings})` takes a reviewed registry snapshot, its designated sender and ordinary Ledger evidence settings. Inside the node, use its `probes` for the exact message text and pinned routes. `report(savedFileFor, signal)` takes a function mapping each receiver address to its original saved job file, plus the run’s abort signal. The result lists verified `{node, tx}` entries separately from unconfirmed `{node, status}` entries. A missing or damaged file at a supplied path marks only that receiver `invalid_saved_job`. A valid signed job for the wrong probe still stops the report before polling. The day labels the challenges; this is one observation, not a claim of continuous availability.

The daily scheduler and report publisher are not enabled by this change. Before connecting the report writer, exercise ordinary publication and crash recovery with the same registered signer: two independent processes must not prepare competing transactions for one account.

## Next feature — candidate when capacity permits

`mycelium-daily-node-report-v1`: integrate the verified observations with the normal node lifecycle, persistent run journal and packaged opt-in overlay. Interrupt a queued request, restart from its saved file and original one-hour cutoff, and verify that no second send or report occurs. Test both the source and the extracted bundle. Use disposable local services. Before enabling a live schedule, establish one transaction writer for the host's own inbox logs and reports and obtain its operator's testnet-only budget. Estimate: 600–1,500 code and test lines.
