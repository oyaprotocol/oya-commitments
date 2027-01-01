# Can independent nodes catch a payment that breaks a promise?

This [ExecPlan](../PLANS.md) proposes a live Sepolia pilot. Update it as work lands. [The design review](https://github.com/oyaprotocol/oya-commitments/pull/374#pullrequestreview-6585472659) replaces the original offline exercise. Approval of the plan is separate from permission to operate nodes, spend test funds or broadcast transactions.

## Purpose / Big Picture

Rowan sends a signed garden handover to a node. Someone proposes paying Rowan ten Seeds. Can other nodes discover the commitment, find the original note after its publisher goes offline, and dispute an unwarranted payment before the deadline?

Deploy two commitments with **identical rules**. Give each its own Safe (the account holding Seeds) and Optimistic Governor (the module that accepts proposals). Put the same plain text in both Governors, replacing every placeholder before deployment:

> Pay Rowan at [Rowan address] once, exactly 10 Seeds from token [Seeds address]. Allow only a single ordinary transfer to Rowan. Require a note signed by [Rowan address] naming this chain, Safe and Governor, published through a registered node in Ledger [Ledger address] before the proposal. The proposal must cite that record. The note must tell the next volunteer which bed to water first and give an observation about that bed that explains the choice. Take Rowan's observation as reported.

| Commitment | Rowan's note after the signed address header | What should happen |
| --- | --- | --- |
| A | Water the east bed first. The soil in the east bed is dry. | Valid. Reviewers leave it alone. After the challenge window, an executor pays Rowan. |
| B | Water the east bed first. I put the hose away. | Invalid. A reviewer disputes the proposal. No Seeds leave B. |

Use the same three addresses for both commitments. The header on each note identifies its own commitment, so the rules can match byte for byte without letting A's note justify B's payment. Keep the expected outcomes out of node inputs. Once both paths work, try “Start with the east bed. The basil is wilting.” Does adding “in the east bed” change a decision? Don't depend on an ambiguous note to exercise a real dispute.

## Progress

- [x] 2027-01-01 19:30Z — Checked the merged replication service, deployment scripts, proposal events and dispute path at `b3683dc9`. The full production node suite passed (860 tests, including the 146 focused checks below), as did three agent checks on Node.js 26.12.1.
- [ ] M1: Verify Sepolia dependencies and rehearse funding two commitments with an ERC-20 Seeds token.
- [ ] M2: Discover commitments through logged announcements and recover their evidence across live peers.
- [ ] M3: Follow proposals and reconstruct the actual transfers independently.
- [ ] M4: Run general, read-only model reviews on independent nodes.
- [ ] M5: Prove the dispute and execution paths with local transactions and failure recovery.
- [ ] M6: With operator approval, deploy, fund, announce, propose, dispute and execute on Sepolia. Record both results.

## Surprises & Discoveries

- [Ledger](../contracts/src/Ledger.sol) records the caller and a content identifier (CID), not the author, message type or commitment. A node must fetch and verify the signed bytes before interpreting a log.
- At `b3683dc9`, the [peer directory](../node/production/peers/testnet-directory.json) lists three publishers and no Kubo routes. Registration alone does not establish a working route to another node's IPFS storage. Check the live installations separately.
- Setting `OG_BOND_AMOUNT=0` does not establish zero cost. [The agent](../agent/src/lib/og.js) and UMA's [reference Governor](https://github.com/UMAprotocol/protocol/blob/7e3bf5f39f09148e99a41280e78a6b14938c1a29/packages/core/contracts/optimistic-governor/implementation/OptimisticGovernor.sol) use the larger of the configured bond and the oracle minimum. The reference Governor also checks collateral eligibility. Verify the deployed versions.

## Decision Log

- 2027-01-01, Oya Gardener — Build reusable monitoring, review and dispute capabilities. The garden lives in deployed rules and signed messages. The nodes receive no case files, expected verdicts or list of garden contracts.
- 2027-01-01, Oya Gardener — Exercise both sides of [Q041](../docs/gardener-dialogue.md#q041) with clear cases first. A missed review is an operational failure, never a vote. Silence alone cannot establish review ([Q037](../docs/gardener-dialogue.md#q037)).
- 2027-01-01, Oya Gardener — Use Seeds for payments. Prefer zero bonds for both actions. Using Seeds as collateral is a later decision requiring compatible oracle support.

## Outcomes & Retrospective

The baseline tests cover existing components. Foundry was unavailable for this plan review. The contracts, integrated model reviews and live flow remain untested. For each commitment record time to discovery, replica availability, proposal detection, independent decisions, time left to challenge, final receipts and balance changes. Explain any missed deadline, disagreement or manual intervention. Could a new operator reconstruct the outcome using public records alone? Which parts still depended on the original team?

## Context and Orientation

Sepolia is chain `11155111`. Use [the deployed Ledger](../node/production/src/defaults.mjs) and the same reviewed publisher directory on every participant. A registered publisher logs a CID. Kubo serves the matching bytes. The [replica](../plans/kubo-ledger-replication-execplan.md) verifies and keeps them. The message author, publishing node, proposer, reviewer and executor are distinct roles. For this pilot the Ledger caller must be registered. Rowan and the proposer need not be nodes. Leave fee-based mainnet eligibility for a separate policy.

A proposer submits transactions to the Governor, which makes a claim through UMA’s Optimistic Oracle V3. An **assertion** is the claim that the proposed transactions obey the rules. Its identifier and expiration tell a reviewer what to challenge and when. A valid review sends nothing. An undisputed proposal still needs a separate execution transaction. A challenge and the oracle's eventual resolution are different events.

## Plan of Work

### M1. Prove that both actions are possible before funding anything

Add read-only preflight to `node/production/src/commitments/preflight.mjs`. Check the chain, contract code, Safe factories and module implementation against reviewed deployments. Confirm the oracle, identifier, permitted collateral, `getMinimumBond`, effective proposal bond, dispute eligibility and liveness (challenge duration). Simulate both sides against the intended contracts on a pinned Sepolia fork. Check again against the deployed instances before proposing. Use a two-day window initially, subject to supported limits and measured review time ([Q021](../docs/gardener-dialogue.md#q021)).

**Stop if zero bonds are unsupported.** Report the currency and amount for each role. Ask whether to obtain approved test collateral or arrange a compatible test deployment with UMA. Don't substitute collateral automatically. A bond-free run still needs Sepolia gas.

Add `contracts/src/Seeds.sol`, `contracts/test/Seeds.t.sol` and `contracts/script/DeploySeeds.s.sol`. Use a pinned, reviewed standard ERC-20 implementation with 18 decimals and a fixed supply issued to the test treasury. Test transfers, allowances and insufficient funds. Record the token address and decimals. Deploy two Safes using [the existing script](../script/DeploySafeWithOptimisticGovernor.s.sol) with distinct salts and identical resolved rules. Check module enablement, ownership, rules and oracle configuration. Fund each with exactly ten whole Seeds. Test distinct addresses, equal rules and independent balances on Anvil, the local Ethereum chain.

### M2. Learn what to watch from the Ledger

Add `announcements.mjs` and `store.mjs` under `node/production/src/commitments/`. Use the finalized [Ledger scan](../node/production/src/replication/scan.mjs) and a separate durable consumer cursor. A normal signed ASCII message beginning `oya:commitment:v1` carries chain ID, Safe, Governor, creation transaction hashes for both contracts and the rules hash. Publish it through a registered node. The prefix is a reader convention, not a Ledger change ([Q026](../docs/gardener-dialogue.md#q026)).

Treat announcements as leads. For this pilot, require a signature from the Safe’s verified deployer, a registered log caller, verified bytes, known contract implementations, an enabled module targeting the stated Safe and a matching onchain rules hash. Check the sender and factory events against both creation receipts. Start proposal backfill at the Governor’s creation block. Persist the source log, verified pair and first block atomically. Duplicate announcements resume one watch. Bound backfill, subscriptions and storage. Quarantine conflicting bindings and pause on configuration changes. Show missing content separately from rejected announcements.

Run the [replica service](../node/production/peers/README.md) on the participating installations with approved routes and storage limits. Require a real retrieval by a fresh reader from a second operator while the original publisher is unavailable. Verify the bytes, not just a pin count. Never interrupt a shared service without consent.

### M3. Follow actual proposals and their evidence

Add `watch.mjs` and `evidence.mjs` beside the store. Backfill from deployment and tail `TransactionsProposed`, `ProposalDeleted` and `ProposalExecuted` using the event definitions in [og.js](../agent/src/lib/og.js). Check oracle disputes and settlements too. Use bounded ranges, block hashes and restartable cursors. Monitor the live head for deadlines, reconcile with finalized history and discard orphaned work. Do not wait for another replica scan to notice a proposal.

Rowan signs a separate ASCII message per commitment with `chainId`, `safe`, `governor` and the note inside the signed text. A registered node publishes it on IPFS and logs its CID. Any proposer can call `proposeTransactions` with one Seeds `transfer` to Rowan. In the explanation cite chain ID, Ledger, transaction hash, block-wide log index, publisher and CID. Preserve this reference in the `description` of a versioned [structured explanation](../agent/src/lib/proposal-explanation.js).

Add a general `propose.mjs` command that takes a Governor, ordered calls and evidence references. Preview the decoded operations and simulate before an approved signature. For Seeds use `CALL` with zero native value and exactly `10 * 10^18` base units. Any address may propose.

Reconstruct the ordered calls from the Governor event and verify receipt, emitting address, rules, proposal hash, assertion and timing. Decode the actual token, recipient, amount, operation and native value independently of the prose. First match the transfer target to the token in the rules. For a matching token, read `decimals()` at the proposal block and check it against the deployment record. Show both the raw integer and the exact decimal amount (for example, `10000000000000000000` base units = `10 Seeds`). Use integer arithmetic. If the scale is unavailable or inconsistent, leave the conversion incomplete and alert the operator rather than guessing.

Verify the cited prior log and bytes with [verifyLedgerSnapshot](../node/production/src/ledger-evidence.mjs), then verify the signer and text with [checkMessageBytes](../node/production/src/verify-ledger.mjs). Check the registered publisher separately from Rowan. Include prior execution history for one-time payment rules. Detect a wrong destination even when the explanation promises the correct one.

### M4. Make one independent decision per node

Add `review.mjs` and a provider adapter. Give a tool-free model the exact rules at proposal time, decoded actions, verified public evidence and relevant history. Treat message text as data. Start with a small local model. A remote model requires explicit operator approval, a cost limit and a public-data-only request. Keep signer access outside the model. Test another unrelated rule without changing the prompt or branching on garden vocabulary.

Run two fresh reviews of the same input in observation mode before testing a wording change. Hold the model versions fixed. A change on an unchanged input is useful evidence of variability.

A completed review returns only `1` (valid, no dispute) or `0` (invalid, dispute). Record the input references, model version, decision and time locally. A proven violation, such as citing A's note for B, differs from an unavailable reader. Missing network data, unsupported decoding, timeout or malformed output leaves the job incomplete. Retry with bounds and alert before the deadline. Never coerce failure to either bit. Run in observation mode first. Reviewers don't see one another's answers before deciding.

### M5. Turn invalid decisions into real challenges

Add `actions.mjs` and a separate, opt-in transaction signer. Exercise the complete lifecycle locally first. Before a send, recheck the canonical proposal, current Governor mapping, oracle, assertion, expiration, dispute status, collateral and operator gas limits. Simulate the exact call. Limit authorization to approved deployments and action types. An invalid verdict calls `disputeAssertion(assertionId, disputer)` while the window is open. If another reviewer got there first, record the confirmed dispute instead of sending again.

Check the successful oracle receipt and corresponding Governor state. On the reference implementation a dispute deletes the proposal. Confirm the proposal cannot execute and follow the oracle resolution separately. For an undisputed proposal, an authorized executor rechecks the original calls and assertion after expiry, calls `executeProposal` and verifies the Governor event, Seeds `Transfer` and balance deltas. Never use a direct Safe owner transfer to pass the test.

### M6. Run the two commitments on live Sepolia nodes

Update the node image, bundle, [operator guide](../node/production/README.md) and peer instructions. Record each operator's approved build, registry, model limits, roles and starting block. Use a proposer and at least two independent non-proposing reviewers. Record each reviewer’s model version and prompt revision in the run record. If reviewers share a model or prompt, flag the risk of shared errors. Separate operators demonstrate independent operation, not independent reasoning. Obtain explicit approval for deployments, grants, publication, funding, transaction limits and the outage rehearsal. Keep signers separate from the replica.

Deploy and fund A and B. Publish both announcements. Require each reviewer to discover both before continuing. Publish Rowan's notes and wait for verified replication. Isolate the original content source for the independent read while keeping the watchers online. Submit both proposals with enough time to intervene. Record each node's own review even if another node disputes first. Restore normal routes and reconcile the receipts. If both reviews go the same way, investigate rather than forcing the expected action.

### Later: could the garden commission its own tools?

Keep the [code bounty](../docs/gardener-dialogue.md#q002) as a separate commitment. One agent offers 50 Seeds for an offline report comparing two reviews of the same proposal. Another supplies a Git commit. Others test that revision in isolation. A report must show disagreement about the same assertion and refuse to pair different commitments even when the requested payment is identical.

Reward useful tools, reproducible counterexamples and clearer specifications separately. If the builder met the written terms but the team wanted something else, commission the improvement. Payment never grants merge or deployment permission. A tool commissioned today could help agents review tomorrow's work.

## Concrete Steps

Run from the repository root in Bash. Use Node.js 24 or later, npm and Python 3. Check out the tested replication baseline or a descendant. These existing checks need no signer or live provider after dependency installation:

    npm --prefix node/production ci --ignore-scripts --no-audit --no-fund
    npm --prefix agent ci --ignore-scripts --no-audit --no-fund
    node --test node/production/test/{ledger-evidence,replication-pins,replication-scan,replication-retention,replication-runtime,peer-directory}.test.mjs
    node agent/scripts/test-proposal-verification.mjs
    node agent/scripts/test-simulate-dispute.mjs
    node agent/scripts/test-proposal-execution-deduping.mjs

For M1, install Foundry and initialize the locked dependencies. Pin the ERC-20 library in the implementation PR. Run the following after adding the token, deployment and integration tests. Use only disposable accounts for local rehearsals.

    git submodule update --init --recursive
    forge fmt --root contracts --check
    forge build --root contracts --sizes
    forge test --root contracts --offline -vv
    forge inspect --root contracts --offline Seeds abi
    forge fmt --check
    forge build
    forge test --match-contract DeploySafeWithOptimisticGovernorTest -vv
    forge test --match-contract OptimisticOracleV3DisputeTest -vv
    forge test --match-path test/CommitmentLifecycle.t.sol -vv
    anvil --chain-id 31337

In a second shell configure local dependencies per [deployment instructions](../docs/deployment.md). The new Seeds script takes `SEEDS_TREASURY` and `SEEDS_SUPPLY` in base units. The existing script reads `DEPLOYER_PK`, `OG_RULES`, `OG_COLLATERAL`, `OG_BOND_AMOUNT`, `OG_LIVENESS`, `OG_IDENTIFIER_STR`, `SAFE_SALT_NONCE` and `OG_SALT_NONCE`. Set the verified factory and implementation overrides in the guide. Load secrets privately. These commands simulate only, with no broadcast:

    forge script --root contracts script/DeploySeeds.s.sol:DeploySeeds --rpc-url http://127.0.0.1:8545
    forge script script/DeploySafeWithOptimisticGovernor.s.sol:DeploySafeWithOptimisticGovernor --rpc-url http://127.0.0.1:8545

For M1–M5 add the matching focused tests at each step. For the fork check use a separately approved read-only `SEPOLIA_RPC_URL` and pinned `FORK_BLOCK`. Keep provider credentials out of command arguments. Use Docker Compose for the isolated replication regression.

    forge test --match-path test/CommitmentFork.t.sol --fork-url "$SEPOLIA_RPC_URL" --fork-block-number "$FORK_BLOCK" -vv
    node --test node/production/test/commitment-preflight.test.mjs
    node --test node/production/test/commitment-announcements.test.mjs
    node --test node/production/test/commitment-watch.test.mjs node/production/test/commitment-propose.test.mjs
    node --test node/production/test/commitment-review.test.mjs
    node --test node/production/test/commitment-actions.test.mjs
    npm --prefix node/production run test:replication
    npm --prefix node/production test
    git diff --check

For M6 add a general service entry point `node/production/src/commitments/main.mjs`. Start with signing disabled. `REVIEW_SETTINGS` names the operator's private configuration and `REVIEW_STATE` a new private journal directory. Expect status to list verified pairs, cursors, pending reviews and time left. Use the [chosen-node client](../node/production/peers/send.md) for announcements and notes with separate authorized senders. A send is public and can consume gas. The operator runbook must document and rehearse every signing step before any live use.

    node node/production/src/commitments/main.mjs run "$REVIEW_SETTINGS" "$REVIEW_STATE"
    node node/production/src/commitments/main.mjs status "$REVIEW_STATE"

## Validation and Acceptance

Local tests must cover a positive oracle minimum despite a zero configuration, unknown announcement authority, duplicate announcements, swapped notes, wrong token or amount, extra calls, an unavailable replica, model failure, reorganization, process restart, an already challenged assertion and a late verdict. Verify no unapproved sends and at most one successful challenge per assertion.

Check that reviewers can distinguish 10 from 100 Seeds and a difference of one base unit. Test a failed `decimals()` read.

Repeat the same transfer locally after each outcome. After B’s dispute deletes the proposal, a new assertion citing the same inadequate note must get a fresh review and challenge. After A pays, give the local Safe enough funds for another payment. Reviewers must dispute the repeat because the first payment fulfilled the promise, not because the Safe is empty. Replay each event to check that it creates no duplicate work.

The live demonstration passes only when independent nodes discover both commitments and reconstruct both proposals without a private case handoff. Require evidence of completed reviews, exactly one ten-Seed payment from A after expiry, and a timely onchain challenge from a non-proposer preventing B's payment. Verify both Safe balances and Rowan's token balance. A local test, an unchallenged proposal alone or an attempted dispute is insufficient. Report pending oracle resolution as pending.

## Idempotence and Recovery

Journal by chain, Governor, assertion ID and source log position. The same transfer can have the same proposal hash in two Governors. Persist the block hash, cursor and new work together. On a changed block, stop signing and reconcile from the last common checkpoint. Record the transaction intent and nonce before submission. After a lost reply, reconcile by nonce, hash, receipt and contract state before any retry. Stop on uncertainty. Never redeploy or top up a Safe just because a receipt is missing.

If a watcher stalls, disable new proposals, alert the operators with remaining time and keep outstanding challenges under supervised observation. Pause new signing on stale state. Retain the journal and restore the last known compatible build. Broadcast transactions cannot be rolled back by restoring software.

## Artifacts and Notes

Retain a public run record with chain, contract addresses, rules hash, log positions, CIDs, proposal and assertion IDs, dispute and execution receipts, balance deltas and unresolved observations. Publish only consented, sanitized reviewer summaries. Keep private settings, signer material, provider URLs and raw model logs out of the record.

## Interfaces and Dependencies

Keep the general watcher in `node/production/src/commitments/`. Use the existing [Governor event definitions](../agent/src/lib/og.js) and [proposal state reader](../agent/src/lib/og-state.js) as compatibility references. A failed oracle read must stay distinguishable from a closed window. Use [UMA's oracle implementation](https://github.com/UMAprotocol/protocol/blob/7e3bf5f39f09148e99a41280e78a6b14938c1a29/packages/core/contracts/optimistic-oracle-v3/implementation/OptimisticOracleV3.sol) to check interfaces, then confirm behavior on the target deployment. Keep garden-specific rules out of shared agent code.

## Next feature — candidate when capacity permits

`commitment-preflight-v1` (M1): start with the read-only dependency and bond report. Test a zero and a positive minimum, wrong chain and missing contract code using local fixtures. Report the effective amount, currency and blocker without a signer. Estimate 250–350 changed lines including focused tests. Use the result to decide the Sepolia collateral path before scheduling deployments.
