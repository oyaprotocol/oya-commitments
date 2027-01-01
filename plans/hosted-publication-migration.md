# Move v0.7.0 publications to the hosted peer

Maintain this ExecPlan according to `PLANS.md`.

## Purpose / Big Picture

Keep historical messages available when the home worker goes offline. An operator should be able to copy an approved list of content identifiers (CIDs), prove the hosted peer has each block and resume after interruption without submitting another job.

## Progress

- [x] 2027-01-01 20:44Z: Compared the v0.7.0 worker and inbox with the new Compose files and checked the upgrade guard.
- [x] 2027-01-01 20:50Z: Exercised export, staged import and offline verification on two disposable Kubo versions.
- [x] 2027-01-01 20:53Z: Staged both role selections using the 0.7.0 Compose files and the proposed stack.
- [x] 2027-01-01 20:56Z: Bundled the helper, documented the handoff and reran the full suite with Docker enabled.
- [x] 2027-01-01 21:11Z: Reproduced the Keychain staging failure, corrected the saved selection and checked both worker configurations with Docker Compose.
- [x] 2027-01-01 21:23Z: Reproduced sender rejection, exercised staging and shutdown, and checked the temporary proxy routes.

- [x] 2027-01-01 21:51Z: Reproduced the sender validation failure using the rendered journal mount. Added a Compose capability check and moved sender startup after intake verification.

## Surprises & Discoveries

Compose 2.39.4 renders the official journal with `bind: {}`. Compose 5.6.1 preserves explicit false. The regression uses the former output and rejects explicit true, a missing directory and a symlink.

Staging saved the temporary Keychain overlay. In a fresh shell Compose then required `OYA_WORKER_SECRET_FILE` even for a Kubo-only operation. The regression failed both with and without the node key managed by Keychain.

The image upgrade checks the entire Compose model. The worker changes its network settings and the inbox adds a new store. The ordinary preview correctly refuses the change. `stage-migration` uses the release verifier but writes candidate files for manual cutover rather than changing the active selection. A completed job does not automatically populate that store.

## Decision Log

2027-01-01, Gardener: Share `saved_selection` between staging and apply. Remap the operator’s original files in order. The Keychain helper adds its overlay only at runtime.

2027-01-01, Gardener: Keep the topology change operator-reviewed. Move approved bytes, not the home identity or all local pins. Verify retained history independently of the job queue (see [Q022](../docs/gardener-dialogue.md#q022)).

2027-01-01, Gardener: Allow only the official sender journal as a writable bind during staging and quiesce. Keep submissions gated through proxy recreation and rehearse startup schema changes on a restored copy before switching.

2027-01-01, Gardener: Check for `config --no-env-resolution` before quiescing rather than assume support by version. Reopen and verify intake before automatic signals because status polling cannot recover a rejected submission.

## Outcomes & Retrospective

The Docker-enabled production suite passed after the sender fix. With a disposable status backend the maintenance proxy returned 503 for jobs and forwarded the status response (204). A restored production database and a full two-host cutover still need operator validation.

After the fix, both staged worker configurations rendered with the real Compose files and no helper variables. Adding the transient overlay back reproduced the failure. The Keychain tests use a simulated worker and do not read real credentials.

On the branch based on `2829d56e`, all 862 production tests passed with the Docker transfer drill enabled. A separate Compose rendering check compared the worker and HTTPS inbox with bundled PostgreSQL at release commit `254ceac6` against the new files. Both staged selections rendered the intended services and left the originals intact. These checks cover the parts separately. Rehearse a complete two-host upgrade with published artifacts and a disposable queue before a live cutover.

## Context and Orientation

Paths below are relative to `node/production`. Kubo is the IPFS daemon. A pin keeps a block through garbage collection. `inbox/compose.worker.yaml` now runs the home daemon offline. `inbox/compose.yaml` runs a separate public daemon called `publication`. The original PostgreSQL queue holds delivery state, including signed transaction checkpoints.

## Plan of Work

Add `scripts/migrate-publications.py` to copy only verified raw blocks. Test missing or damaged data, wrong identities and restarts before adding it to `scripts/publish-image.sh` and the `scripts/upgrade-node.py` archive allowlist. In `scripts/upgrade-node.py`, stage verified release selectors for the two hosts. Exercise `stage_migration` in `test/upgrade-node_test.py` with matching and redirected storage. Put maintenance and recovery steps in `upgrade-node.md` and link both role guides.

## Concrete Steps

From the repository root, run:

    npm --prefix node/production ci --ignore-scripts
    node --test node/production/test/{migrate-publications,publish-image,upgrade-node}.test.mjs
    docker pull ipfs/kubo:v0.43.0@sha256:63f5502f7a01b82a675e45bae81b2f5dfa90248ec4a86cd0a58c218347e1f2d2
    docker pull ipfs/kubo:v0.43.2@sha256:31b965f24ee47e3cb3832a5e3973f5102dd643932a9621a8c2fd7dbe5a0a799b
    OYA_MIGRATION_DOCKER=1 npm --prefix node/production test

Use the target digest from `inbox/compose.yaml` if it changes. The opt-in test uses only locally present images. The standard suite covers interruption, damaged bytes and wrong identities without Docker.

## Validation and Acceptance

Require an exact inventory match before pinning. Read each hosted block offline, check its hash and recursive pin. Exercise an interrupted transfer and verify no unrelated pin is copied. Packaging must include the tested helper and the ordinary topology guard must still reject incompatible upgrades.

## Idempotence and Recovery

Keep verified backups of both installations. Recheck staged files before retrying. Use the same approved inventory and peers. Stop on disagreement. Preserve the current queue and both volumes after any failure. Reconcile in-flight transactions before returning to service.

## Artifacts and Notes

Keep actual installation records, inventories, exports and checksums outside the repository. The disposable peers returned `verify: 2 approved blocks checked` after source shutdown, target restart and garbage collection. The unapproved control was unavailable.

## Interfaces and Dependencies

Python 3.9+, Docker Compose and Kubo in the existing containers suffice. Use the local Docker engine. No signing keys or RPC access are needed for the transfer.
