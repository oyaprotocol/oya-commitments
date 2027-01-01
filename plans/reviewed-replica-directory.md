# Update replica routes independently of the image

Maintain this ExecPlan according to `PLANS.md`.

## Purpose / Big Picture

An operator can review a new address book, check it offline and restart the same replica image with new Kubo routes. Kubo is the IPFS daemon that connects to other peers.

## Progress

- [x] 2027-01-01 20:44Z: Traced the bundled directory through peer selection and the journal.
- [x] 2027-01-01 20:46Z: Exercised startup, rejection and rollback in eight runtime tests.
- [x] 2027-01-01 20:48Z: Documented rollout and rollback. Tested the packaged service with a separate snapshot.

## Surprises & Discoveries

`src/replication/store.mjs` treats the sorted publisher set as part of the journal's identity. Changing routes can reuse progress. Adding a publisher could leave holes in old history.

## Decision Log

2027-01-01, Gardener: Pin the exact reviewed bytes in private settings. Use a read-only file beside those settings, not a network fetch. Keep sender permissions independent of replica discovery (see [Q040](../docs/gardener-dialogue.md#q040)).

## Outcomes & Retrospective

All 864 production tests passed on Node.js 26.12.1. The isolated Docker drill used a separate read-only directory instead of replacing the image registry. With A offline and B restarted, a fresh reader recovered the exact signed bytes from B. The test uses a synthetic Ledger and an internal network. Operators still need to approve actual routes and check public reachability.

## Context and Orientation

Paths below are relative to `node/production`. `src/replication/main.mjs` starts a writer. `createPeering` in `src/replication/peers.mjs` validates all routes before contacting peers. `peerNodes` selects connections. The complete list determines whose Ledger events count. The journal records which blocks the replica has already scanned.

## Plan of Work

First add optional `directorySha256`, a SHA-256 checksum of `replica-directory.json`, and a `check-directory` command. Exercise them in `test/replication-runtime.test.mjs` against a local HTTP fixture. Then add a reviewed update procedure to `peers/README.md` and run the isolated service test.

## Concrete Steps

From the repository root, run:

    npm --prefix node/production ci --ignore-scripts
    node --test node/production/test/replication-runtime.test.mjs
    npm --prefix node/production test
    npm --prefix node/production run test:replication

## Validation and Acceptance

Use the same journal for a new route. Check the actual peering request and status checksum. Reject a changed file before contacting Kubo. Reject changed membership on resume before dialing or scanning. The Docker drill must recover a message with the publisher offline.

## Idempotence and Recovery

Keep the previous settings and file together. Stop the writer, clear stale runtime peering with a coordinated Kubo restart and restore the previous pair. Preserve the journal and its matching Kubo repository. A membership change requires separate state and backfill.

## Artifacts and Notes

The isolated drill printed `C: first peer timed out, second returned the exact signed signal`. The status snapshot identifies the selected checksum. An earlier snapshot can outlive a failed startup. Check the exit code and observation time.

## Interfaces and Dependencies

Use Node.js 24, existing `readBounded` for owned private files, and Docker Compose for isolated testing. The local tests use no operator credentials or public RPC.
