# Check testnet node logs with Mycelium

## Purpose / Big Picture

Once a day, an operator can look up one Mycelium log on the testnet Ledger and see which nodes published and logged the messages Mycelium sent them. Each validated node log is identified by its transaction hash. Other nodes and the frontend can use this report later.

## Progress

- [x] 2026-12-07: Identified the existing send, evidence and logging helpers.
- [ ] Mark the official agent in the registry and send a daily message to every listed node.
- [ ] Check each node’s evidence and publish the daily report. Test the whole trip locally.

## Context and Orientation

Mycelium runs inside a node. Any node can host it, but only one agent is official. The registry is `node/production/peers/testnet-directory.json`. IPFS stores published bytes under a content identifier (CID). The Ledger records who logged a CID onchain.

## Plan of Work

1. Add an optional `myceliumAddress` to the hosting node’s registry entry. Update directory parsing and tests to preserve it and reject competing designations. Use the official agent’s signing address, which need not equal its host’s address. Operators who want to receive probes allowlist that signer on both inbox and worker. They need not grant every registered node permission to publish or spend gas.
2. Put the agent in `agent-library/agents/mycelium/`. Once per UTC day, take a copy of the official registry and send one distinct signed message to each node in it, including the host. Use `sendToPeer` in `node/production/src/peers/send.mjs`. Save each request so the agent can check it later.
3. Read each request’s status. Use `verifyPeerPublication` and its `verifyLedgerEvidence` checks to retrieve the published bytes, match the signed message and verify that the intended node logged that CID on the configured Ledger. A successful send or a node saying “logged” is not enough.
4. Publish one daily report to IPFS. List each node and the transaction hash of each node log validated for that day. Mark missing or invalid evidence separately so readers can distinguish it from success. Post the report CID to the Ledger with `logCheckpointedCid` in `node/production/src/inbox/processor.mjs`, just like an ordinary log.

## Concrete Steps

From the repository root, use Node 24 and run `npm ci --prefix node/production`, then `npm test --prefix node/production` to exercise the existing publication and logging tests. Have the agent run those existing publication and logging tests against local fixtures as part of its daily validation. If the tests fail, retain the observations and do not attest to them. Use the same evidence checks on each real node’s message. Add and run `node --test agent-library/agents/mycelium/test-agent.test.mjs` for the daily workflow.

## Validation and Acceptance

Give the agent three local fixture nodes. Have one publish and log the correct message, one publish without logging, and one log a different message. All three receive a probe. Only the first transaction hash belongs in the validated list. Retrieve the report through its Ledger CID and compare it with those outcomes. Repeat after a simulated restart: expect no duplicate sends or daily log. Run the production suite and the new fixture tests before proposing implementation.

## Idempotence and Recovery

Save the date, roster, send attempts and report transaction checkpoint before retrying. Resume from saved requests and look up uncertain transactions before sending anything again. If evidence is unavailable, record that rather than guessing.

## Interfaces and Dependencies

The fixture needs local inbox, IPFS and chain test doubles. Live operation needs an operator-approved testnet signer and gas budget. One probe per node per day bounds routine receiver spending.

## Surprises & Discoveries

`verifyPeerPublication` already takes the saved request, reported CID and transaction hash. The agent can reuse the sender’s checks instead of trusting a status response.

## Decision Log

2026-12-07 / Oya Gardener: Keep the official address in the registry so receivers and future report readers can identify the same agent. Leave frontend display and downstream use for a separate change.

## Artifacts and Notes

The public artifact is the daily report. Its Ledger transaction points to the report CID; the hashes inside identify the individual node transactions it validated.

## Outcomes & Retrospective

This is the implementation plan. No agent has been deployed or live messages sent as part of this change.
