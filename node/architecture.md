# Node architecture: follow one signed message

A sender signs “The bridge is open.” The job status says `logged`. Can someone who has never seen the message read it after the publisher goes offline?

**Yes, if another reachable peer kept a copy.** The Sepolia Ledger records the content identifier (CID) of the signed message. It tells the reader which bytes to ask for, not which computers have them.

## From the inbox to the Ledger

This example follows a new job in a [source build with a hosted publication store](production/host-inbox.md#hosted-publication-store-source-builds). The worker and the inbox each run Kubo, the IPFS software. Pinning a message tells that Kubo to keep it through garbage collection.

```mermaid
flowchart LR
    S[Sender] -->|"1. signed job"| I[("Inbox and PostgreSQL")]
    W["Local worker<br/>pins locally in offline Kubo"] -->|"2. reports CID"| I
    I -->|"3. pins the same bytes"| A["Hosted Kubo A"]
    W -->|"4. transaction with the CID"| L["Sepolia Ledger"]
    L -.->|"event: node and CID"| B["Replica B"]
    A -.->|"bytes by CID"| B
    B -.->|"bytes after A stops"| C["Reader C"]
```

Solid arrows show the source build. Dotted arrows show how a separate replica keeps the message available.

| Step | What happens to the message |
| --- | --- |
| 1. [Sender → inbox](production/inbox-api.md#agent-endpoints) | The sender signs the text and a separate request naming the destination. The inbox checks both signatures and the allowlist. HTTP 202 means PostgreSQL has saved the job. The worker can still be offline. |
| 2. [Local worker](production/src/inbox/processor.mjs) | The worker polls the inbox over HTTPS and checks the job again. It pins the signed message (text, signer and signature) in its local Kubo. This Kubo runs offline. |
| 3. [Inbox → hosted Kubo A](production/src/inbox/publication-store.mjs) | When the worker sends the CID back, the inbox rebuilds the signed message from PostgreSQL. It checks the CID, pins the bytes on its public peer A and reads them back. The message can be public even if the transaction later reverts. |
| 4. [Worker → Ledger](production/inbox-api.md#transaction-safety) | The worker saves the signed transaction in the inbox before broadcasting so it can reuse it after a timeout. It reports `logged` after checking the receipt for the expected node and CID. |

The worker signs the transaction with the **node account**. That’s the address in the [Ledger event](../contracts/src/Ledger.sol). To check **who signed the text**, verify the [message against the expected sender](production/inbox-api.md#verify-the-author-of-a-saved-message).

## What if the publisher goes offline?

If only the worker stops, a reader can still [try the hosted copy on A](production/host-inbox.md#check-a-hosted-copy-source-builds). To survive the loss of A too, another peer needs to copy the message while it’s available.

[Start replica B separately](production/peers/README.md#set-up-a-separate-replica). Starting a worker doesn’t start a replica.

1. **Replica B finds the event.** B’s [scanner](production/src/replication/store.mjs) saves event positions and its progress through finalized blocks together in SQLite. A scan can be `caught_up` while messages still await download.
2. **B copies from A.** B [checks the event and the publisher’s registration](production/src/replication/replicate.mjs), then asks Kubo for the message by CID. It verifies the bytes and signature before reserving space and pinning. Two events can name the same bytes. B checks each event separately but needs only one copy.
3. **B checks its own disk.** B [checks the pin and reads the block offline](production/src/replication/kubo.mjs) so a download can’t hide a missing local copy. If Kubo’s reply to a pin request gets lost, the same check can confirm the copy without downloading again.
4. **Reader C tries B after A stops.** The [peer directory](production/peers/README.md#optional-kubo-routes-for-replication) can give C a route to B. To test B specifically, C needs an empty repository and no other connected peers during that read. A successful read of the original bytes shows that B could serve the message at that time.

## See the difference between a cache and a pin

With [Node.js 24, the production dependencies and Docker Compose](../plans/kubo-ledger-replication-execplan.md#concrete-steps), run from the repository root:

```sh
npm --prefix node/production run test:replication
```

The [isolated transfer test](production/scripts/test-kubo-replication.mjs) uses a synthetic Ledger event and four real Kubo peers. B fetches two messages from A but pins only one. The test stops A and restarts B. At this point B can read **both** messages offline.

Garbage collection on B removes the unpinned block. C tries an empty peer D first. When that read times out, C disconnects from D, connects to B and verifies the pinned message. The unpinned message should be gone. That’s why an offline read alone isn’t enough to confirm retention.
