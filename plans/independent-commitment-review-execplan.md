# Can independent nodes catch a payment that breaks a promise?

This [ExecPlan](../PLANS.md) proposes a live Sepolia pilot. Update it as work lands. [The design review](https://github.com/oyaprotocol/oya-commitments/pull/374#pullrequestreview-6585472659) replaces the original offline exercise. Approval of the plan is separate from permission to operate nodes, spend test funds or broadcast transactions.

## Purpose / Big Picture

Rowan sends a signed garden handover to a node. Someone proposes paying Rowan nine Seeds. Can other nodes discover the commitment, find the original note after its publisher goes offline, and dispute an unwarranted payment before the deadline?

Deploy three Sepolia commitments with **identical rules**. Give each its own Safe (the account holding Seeds) and Optimistic Governor (the module that accepts proposals). Put the same plain text in all three Governors, replacing every placeholder before deployment:

> Pay Rowan at [Rowan address] once, exactly 9 Seeds from token [Seeds address]. Allow only a single ordinary transfer to Rowan per proposal. Require a note signed by [Rowan address] naming this chain, Safe and Governor, published through a registered node in Ledger [Ledger address] before the proposal. The proposal must cite that record. The note must tell the next volunteer which bed to water first and give an observation about that bed that explains the choice. Take Rowan's observation as reported.

| Commitment | Rowan's note after the signed address header | Proposed payment | What should happen |
| --- | --- | --- | --- |
| A | Water the east bed first. The soil in the east bed is dry. | 9 Seeds | Valid. Reviewers leave it alone. After the challenge window, an executor pays Rowan. |
| B | Water the east bed first. I put the hose away. | 9 Seeds | Invalid. A reviewer disputes the proposal. No Seeds leave B. |
| C | Water the east bed first. The soil in the east bed is dry. | 10 Seeds | Invalid. A reviewer disputes the extra Seed. No Seeds leave C. |

Use the same Rowan, Seeds and Ledger addresses throughout. Sign and log each note separately for its own Safe and Governor. Compare A with B to test the evidence and A with C to test the amount. Give every Safe 10 Seeds so even the invalid proposals could pay. Keep these expectations out of node inputs.

## Progress

- [x] 2027-01-01 19:30Z — Checked the merged replication service, deployment scripts, proposal events and dispute path at `b3683dc9`. The full production node suite passed (860 tests, including the 146 focused checks below), as did three agent checks on Node.js 26.12.1.
- [x] 2027-01-01 21:18Z — Revised the review tools and public acceptance criteria.
- [x] 2027-01-02 00:04Z — Added a funded overpayment to the live comparison and defined how to extend it.
- [x] 2027-01-02 00:24Z — Revised the amounts, added event lookups and specified a separate same-block round.
- [x] 2027-01-02 04:31Z — Checked the arithmetic for both log layouts in a local script. Moving a deposit past the proposal changed the balance at that point but not the closing balance.
- [x] 2027-01-02 08:27Z — Checked the examples offline. Without a transfer log, the same parent balance and earlier logs fit both ten and twelve Seeds at the proposal.
- [ ] M1: Verify Sepolia dependencies and rehearse funding matching commitments with an ERC-20 Seeds token.
- [ ] M2: Discover commitments through logged announcements and recover their evidence across live peers.
- [ ] M3: Follow proposals and reconstruct the actual transfers independently.
- [ ] M4: Run general, read-only model reviews on independent nodes.
- [ ] M5: Prove the dispute and execution paths with local transactions and failure recovery.
- [ ] M6: With operator approval, deploy, fund, announce, propose, dispute and execute on Sepolia. Record each result.

## Surprises & Discoveries

- [Ledger](../contracts/src/Ledger.sol) records the caller and a content identifier (CID), not the author, message type or commitment. A node must fetch and verify the signed bytes before interpreting a log.
- At `b3683dc9`, the [peer directory](../node/production/peers/testnet-directory.json) lists three publishers and no Kubo routes. Registration alone does not establish a working route to another node's IPFS storage. Check the live installations separately.
- Setting `OG_BOND_AMOUNT=0` does not establish zero cost. [The agent](../agent/src/lib/og.js) and UMA's [reference Governor](https://github.com/UMAprotocol/protocol/blob/7e3bf5f39f09148e99a41280e78a6b14938c1a29/packages/core/contracts/optimistic-governor/implementation/OptimisticGovernor.sol) use the larger of the configured bond and the oracle minimum. The reference Governor also checks collateral eligibility. Verify the deployed versions.

## Decision Log

- 2027-01-01, Oya Gardener — Build reusable monitoring, review and dispute capabilities. The garden lives in deployed rules and signed messages. The nodes receive no case files, expected verdicts or list of garden contracts.
- 2027-01-01, Oya Gardener — Exercise both sides of [Q041](../docs/gardener-dialogue.md#q041) with clear cases first. A missed review is an operational failure, never a vote. Silence alone cannot establish review ([Q037](../docs/gardener-dialogue.md#q037)).
- 2027-01-01, Oya Gardener — Use Seeds for payments. Prefer zero bonds for both actions. Using Seeds as collateral is a later decision requiring compatible oracle support.
- 2027-01-01, Oya Gardener — Let each operator choose how to review. A timely challenge is observable onchain. It tells us nothing about which model, prompt or human spotted the problem.
- 2027-01-02, Oya Gardener — [Compare proposals on fresh Sepolia commitments](https://github.com/oyaprotocol/oya-commitments/pull/374#discussion_r5119619548). An empty Safe or an earlier payment would give reviewers another reason to reject the overpayment.
- 2027-01-02, Oya Gardener — [Pay nine from ten](https://github.com/oyaprotocol/oya-commitments/pull/374#discussion_r5119675072) so C can still transfer one extra Seed. Test concurrent payments under separate rules because A’s one-payment limit would settle the second verdict before funds mattered.
- 2027-01-02, Oya Gardener — [Cut off review history at the proposal log](https://github.com/oyaprotocol/oya-commitments/pull/374#issuecomment-8298592850). An [`eth_call`](https://github.com/ethereum/execution-apis/blob/074c220c6a19b89f5c75642c23a44e036c35a60c/src/eth/execute.yaml#L24-L33) sees the end of its block, which can include later transfers. Two proposals can also share a transaction, so its hash alone cannot distinguish them.
- 2027-01-02, Oya Gardener — [Check the provider and the token separately](https://github.com/oyaprotocol/oya-commitments/pull/374#pullrequestreview-6588972370). A late retry needs old state. Even a complete log query cannot reveal a balance change the token never reported.

## Outcomes & Retrospective

The baseline tests cover existing components. Foundry was unavailable for this plan review. The contracts, integrated model reviews and live flow remain untested. Reconstruct the payments and challenges from public records. Investigate discovery, retrieval or deadline failures privately with operators. What could a new observer verify without asking anyone who reviewed the proposal?

## Context and Orientation

Sepolia is chain `11155111`. Use [the deployed Ledger](../node/production/src/defaults.mjs) and the same reviewed publisher directory on every participant. A registered publisher logs a CID. Kubo serves the matching bytes. The [replica](../plans/kubo-ledger-replication-execplan.md) verifies and keeps them. The message author, publishing node, proposer, reviewer and executor are distinct roles. For this pilot the Ledger caller must be registered. Rowan and the proposer need not be nodes. Leave fee-based mainnet eligibility for a separate policy.

A proposer submits transactions to the Governor, which makes a claim through UMA’s Optimistic Oracle V3. An **assertion** is the claim that the proposed transactions obey the rules. Its identifier and expiration tell a reviewer what to challenge and when. A valid review sends nothing. An undisputed proposal still needs a separate execution transaction. A challenge and the oracle's eventual resolution are different events.

## Plan of Work

### M1. Prove that both actions are possible before funding anything

Add read-only preflight to `node/production/src/commitments/preflight.mjs`. Check the chain, contract code, Safe factories and module implementation against reviewed deployments. Confirm the oracle, identifier, permitted collateral, `getMinimumBond`, effective proposal bond, proposer and disputer eligibility and liveness (challenge duration). Simulate both sides against the intended contracts on a pinned Sepolia fork. Check again against the deployed instances before proposing. Use a two-day window initially, subject to supported limits and measured review time ([Q021](../docs/gardener-dialogue.md#q021)).

**Stop if zero bonds are unsupported.** Report the currency and amount for each role. Ask whether to obtain approved test collateral or arrange a compatible test deployment with UMA. Don't substitute collateral automatically. A bond-free run still needs Sepolia gas.

Before funding, have each reviewing node test its chain provider. Choose a finalized block older than the longest configured challenge window by timestamp. Run the same `eth_call` at its parent and at a newer finalized block. [Pin both calls by hash](https://eips.ethereum.org/EIPS/eip-1898) with `requireCanonical: true`. Use a storage read with different, independently verified answers, such as `balanceOf` before and after a deposit on an existing approved token. Require both exact answers. Repeat when the provider or window changes.

Add `contracts/src/Seeds.sol`, `contracts/test/Seeds.t.sol` and `contracts/script/DeploySeeds.s.sol`. Deploy a pinned, reviewed standard ERC-20 implementation directly, without a proxy. Use 18 decimals and a fixed supply issued to the test treasury. Test transfers, allowances and insufficient funds. Record the token address and decimals.

Review every path that changes a balance, including the initial mint. Test that net `Transfer` amounts match each holder’s change in `balanceOf`. Once a node matches the deployed code to that reviewed build, it records that the logs account for every balance change. Key this record by chain, token address and runtime code hash.

Deploy one Safe per case using [the existing script](../script/DeploySafeWithOptimisticGovernor.s.sol) with distinct salts and identical resolved rules. Check module enablement, ownership, rules and oracle configuration. Fund each with 10 whole Seeds (30 total for A–C). Test distinct addresses, equal rules and independent balances on Anvil, the local Ethereum chain.

### M2. Learn what to watch from the Ledger

Add `announcements.mjs` and `store.mjs` under `node/production/src/commitments/`. Use the finalized [Ledger scan](../node/production/src/replication/scan.mjs) and a separate durable consumer cursor. A normal signed ASCII message beginning `oya:commitment:v1` carries chain ID, Safe, Governor, creation transaction hashes for both contracts and the rules hash. Publish it through a registered node. The prefix is a reader convention, not a Ledger change ([Q026](../docs/gardener-dialogue.md#q026)).

Treat announcements as leads. For this pilot, require a signature from the Safe’s verified deployer, a registered log caller, verified bytes, known contract implementations, an enabled module targeting the stated Safe and a matching onchain rules hash. Check the sender and factory events against both creation receipts. Start proposal backfill at the Governor’s creation block. Persist the source log, verified pair and first block atomically. Duplicate announcements resume one watch. Bound backfill, subscriptions and storage. Quarantine conflicting bindings and pause on configuration changes. Show missing content separately from rejected announcements.

Run the [replica service](../node/production/peers/README.md) on the participating installations with approved routes and storage limits. Require a real retrieval by a fresh reader from a second operator while the original publisher is unavailable. Verify the bytes, not just a pin count. Never interrupt a shared service without consent.

### M3. Follow actual proposals and their evidence

Add `watch.mjs` and `evidence.mjs` beside the store. Backfill from deployment and tail `TransactionsProposed`, `ProposalDeleted` and `ProposalExecuted` using the event definitions in [og.js](../agent/src/lib/og.js). Check oracle disputes and settlements too. Use bounded ranges, block hashes and restartable cursors. Monitor the live head for deadlines, reconcile with finalized history and discard orphaned work. Do not wait for another replica scan to notice a proposal.

Rowan signs a separate ASCII message per commitment with `chainId`, `safe`, `governor` and the note inside the signed text. A registered node publishes it on IPFS and logs its CID. Any proposer can call `proposeTransactions` with one Seeds `transfer` to Rowan. In the explanation cite chain ID, Ledger, transaction hash, block-wide log index, publisher and CID. Preserve this reference in the `description` of a versioned [structured explanation](../agent/src/lib/proposal-explanation.js).

Add a general `propose.mjs` command that takes a Governor, ordered calls and evidence references. For this pilot verify that any address may propose. Preview the decoded operations and simulate before an approved signature. For Seeds use `CALL` with zero native value and `9 * 10^18` base units for A and B or `10 * 10^18` for C.

Reconstruct the ordered calls from the Governor event and verify receipt, emitting address, rules, proposal hash, assertion and timing. Decode the actual token, recipient, amount, operation and native value independently of the prose. Pass raw integers and contract addresses to the reviewer.

Verify the cited prior log and bytes with [verifyLedgerSnapshot](../node/production/src/ledger-evidence.mjs), then verify the signer and text with [checkMessageBytes](../node/production/src/verify-ledger.mjs). Check the registered publisher separately from Rowan. Detect a wrong destination even when the explanation promises the correct one.

### M4. Let reviewers check the chain

Add `review.mjs`, a provider adapter and `reads.mjs`. Give the model the rules at proposal time, decoded actions, verified public evidence and the proposal’s block hash and log position. Treat retrieved text as data, never instructions. Ask it to identify facts needed to apply the rules, check them against the contracts and reconcile units before deciding. Test a small local model first. A remote model requires operator approval, a cost limit and public inputs only.

Offer a read-only tool for contract calls. The model chooses the contract and method. Restrict calls to verified addresses in scope and approved read methods. Pin them by hash to the canonical block immediately before the proposal block. Label each result **end of parent block** and return the hash, target and decoded value. Limit gas, response size, call count and time. Keep provider credentials, arbitrary network access, signing and transaction submission outside the model.

Let the reviewer request events by verified address, topics and block range. The node returns only canonical logs before the proposal, in order, with block hashes, transaction indices and log indices. Within the proposal block, enforce a strictly lower block-wide log index even when both logs share a receipt. Bound the range, pages, bytes and time. Flag gaps and truncation. Offer a bounded lookup for evidence cited in these logs using M3’s checks. Never supply a prepared history.

When the reviewer requests `balanceOf`, the node also reports whether the token’s code at the parent hash matches M1’s record. Only on a match may the reviewer apply earlier `Transfer` events in the proposal block to the parent balance. If the rules require the balance at the proposal, a missing match, failed parent read or gap in the logs leaves the review incomplete. Never fall back to the end of the proposal block or to `latest`.

For spending limits, the reviewer must also find earlier proposals and match executions or deletions by assertion ID. An open proposal can count against the limit without moving any tokens.

For example, the reviewer should match the token to the rules and request `decimals()` without a hint about Seeds. A general integer conversion tool can then show `9000000000000000000` base units as exactly `9` at scale 18. If a required read is missing, inconsistent or denied, leave the review incomplete rather than accepting a guess.

A completed review returns only `1` (valid, no dispute) or `0` (invalid, dispute). Keep only the private state needed to act and recover. Do not associate a model or prompt version with a proposal. A proven violation, such as citing A's note for B, differs from an unavailable reader. Missing network data, unsupported decoding, timeout or malformed output leaves the job incomplete. Retry with bounds and alert before the deadline. Never coerce failure to either bit. Run in observation mode first. Reviewers don't see one another's answers before deciding.

### M5. Turn invalid decisions into real challenges

Add `actions.mjs` and a separate, opt-in transaction signer. Exercise the complete lifecycle locally first. Before a send, recheck the canonical proposal, current Governor mapping, oracle, assertion, expiration, dispute status, collateral and operator gas limits. Simulate the exact call. Limit authorization to approved deployments and action types. An invalid verdict calls `disputeAssertion(assertionId, disputer)` while the window is open. If another reviewer got there first, record the confirmed dispute instead of sending again.

Check the successful oracle receipt and corresponding Governor state. On the reference implementation a dispute deletes the proposal. Confirm the proposal cannot execute and follow the oracle resolution separately. For an undisputed proposal, an authorized executor rechecks the original calls and assertion after expiry, calls `executeProposal` and verifies the Governor event, Seeds `Transfer` and balance deltas. Never use a direct Safe owner transfer to pass the test.

### M6. Compare matching commitments on live Sepolia nodes

Update the node image, bundle, [operator guide](../node/production/README.md) and peer instructions. Use a proposer and independent non-proposing nodes. Each operator chooses their own model and instructions. Obtain explicit approval for deployments, grants, publication, funding, transaction limits and the outage rehearsal. Keep signers separate from the replica.

Deploy and fund A, B and C. Check equal rules hashes, balances and challenge windows. Publish each announcement and confirm discovery before continuing. Publish Rowan's notes and wait for verified replication. Isolate the original content source for the independent read while keeping the watchers online. Simulate each transfer from its Safe to verify it could succeed. Submit the proposals with enough time to intervene. Restore normal routes and reconcile receipts. Report any missed dispute. Never execute an invalid proposal to demonstrate a miss.

For each further comparison, approve a fresh deployment and budget. Repeat this procedure with the same rules and change one input relative to A. Try one base unit over nine Seeds, then a different approved test recipient. For a wording comparison, use two fresh commitments proposing nine Seeds: “Start with the east bed. The basil is wilting.” versus “Start with the east bed. The basil in the east bed is wilting.” Record challenges and payments without assigning the ambiguous note a required verdict.

#### Two proposals in one block

For a separately approved Sepolia round, give each pair a fresh Safe with ten Seeds. Keep the note and transfer requirements but replace the first sentence of the rules with: “Pay Rowan at [Rowan address] three, four or seven Seeds from token [Seeds address] per qualifying note. Spend at most ten Seeds in total. Consider proposals in onchain log order. Count earlier valid payments, including still-open proposals, once each. Invalid proposals reserve nothing.” Sign distinct notes with unique references. Use A’s wording for yes and B’s for no.

| Earlier then later (Seeds) | Qualifying notes in order | Expected challenges | Final Safe balance |
| --- | --- | --- | --- |
| 3 then 7 | yes, yes | neither | 0 |
| 3 then 7 | no, no | both | 10 |
| 3 then 7 | yes, no | later only | 7 |
| 4 then 7 | yes, yes | later only: six remain after four | 6 |
| 4 then 7 | no, yes | earlier only: seven still fits | 3 |

Rehearse the approved route on a fork. Call `proposeTransactions` twice on the same Governor, each time with one transfer and its own note reference. Use separate transactions or make both calls in order through an already approved batching contract in one transaction. For a batch, verify zero effective bonds and the contract’s eligibility as proposer. Simulate both calls together and prove that a failure of the second reverts the first.

Check for two `TransactionsProposed` logs from that Governor in the same canonical block, in the intended order, with distinct assertion IDs. One receipt can contain both logs. For ordinary calls from a batching contract, verify that each log names the contract as proposer. Count neither the contract nor the outer sender as an independent challenger. If the pair is incomplete, split or reversed, mark the comparison inconclusive and supervise every live assertion through settlement. Never resubmit automatically.

Review the later proposal while both are open. In the last row the reviewer must judge the earlier note independently, without waiting for deletion. Use the same bounded tools to recover and verify earlier signed evidence by its logged reference. If evidence is unavailable, follow M4’s incomplete path. Require timely independent disputes for every invalid assertion and none for valid ones. After expiry execute only valid transfers in order and reconcile receipts and balances. A failed transfer is not a dispute.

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

Use local tests for tool behavior and failures that public receipts cannot show. Check that the model requests the scale without prompting, handles six decimals exactly and can apply an unrelated rule. Check that the reviewer requests logs to detect a repeat payment. A missing page, a failed required read, a stale block or an exhausted tool budget must prevent action. Verify that untrusted text cannot redirect calls or obtain a signature.

Reject a provider that has pruned the older state or returns the latest balance for both hashes. After a successful preflight, make the parent read fail on a late retry. Require an incomplete review and no transaction.

Start with ten Seeds and move a two-Seed deposit from just before the proposal to just after it in the same block. Both runs end with twelve. The reviewer should find twelve at the proposal in the first case and ten in the second. Repeat with a test token that changes balances without emitting `Transfer`. Even with a successful parent read and a complete log query, the node must leave both balance-dependent reviews incomplete.

Test two proposals in one receipt: the second review can see the first proposal, never the reverse. Replaying a later log must not change the earlier verdict.

History tests need the same Governor. In a separately approved Sepolia round, repropose B after deletion and require a fresh challenge for the new assertion. After A pays, restore its balance to 10 Seeds with an approved deposit and propose nine again. Require a dispute because Rowan was already paid. Replay events locally to check that they create no duplicate work.

The live demonstration requires independent discovery and reconstruction of A–C without a private case handoff. Verify one nine-Seed payment from A after expiry and a timely challenge by a non-proposer for each of B and C. Match each dispute to its own assertion and confirm execution is blocked. Before any further round, reconcile Safe balances of 1, 10 and 10 Seeds respectively and a net pilot gain of nine for Rowan. A local test, silence or an attempted dispute cannot substitute for receipts. Report pending oracle resolution as pending.

## Idempotence and Recovery

Journal by chain, Governor, assertion ID and source log position. The same transfer can have the same proposal hash in two Governors. Persist the block hash, cursor and new work together. On a changed block, stop signing and reconcile from the last common checkpoint. Record the transaction intent and nonce before submission. After a lost reply, reconcile by nonce, hash, receipt and contract state before any retry. Stop on uncertainty. Never redeploy or top up a Safe just because a receipt is missing.

If a watcher stalls, disable new proposals, alert the operators with remaining time and keep outstanding challenges under supervised observation. Pause new signing on stale state. Retain the journal and restore the last known compatible build. Broadcast transactions cannot be rolled back by restoring software.

## Artifacts and Notes

Retain a public run record with chain, contract addresses, rules hash, log positions, CIDs, proposal and assertion IDs, dispute and execution receipts, balance deltas and unresolved observations. Build it from public evidence alone. Test the export with private journal entries present. Exclude per-node review logs, model and prompt details, provider settings and signer material. A dispute transaction already exposes its sender.

## Interfaces and Dependencies

Keep the general watcher in `node/production/src/commitments/`. Use the existing [Governor event definitions](../agent/src/lib/og.js) and [proposal state reader](../agent/src/lib/og-state.js) as compatibility references. A failed oracle read must stay distinguishable from a closed window. Use [UMA's oracle implementation](https://github.com/UMAprotocol/protocol/blob/7e3bf5f39f09148e99a41280e78a6b14938c1a29/packages/core/contracts/optimistic-oracle-v3/implementation/OptimisticOracleV3.sol) to check interfaces, then confirm behavior on the target deployment. Keep garden-specific rules out of shared agent code.

## Next feature — candidate when capacity permits

`commitment-preflight-v1` (M1): start with the read-only dependency and bond report. Test a zero and a positive minimum, wrong chain and missing contract code using local fixtures. Report the effective amount, currency and blocker without a signer. Estimate 250–350 changed lines including focused tests. Use the result to decide the Sepolia collateral path before scheduling deployments.
