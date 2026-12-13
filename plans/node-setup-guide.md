# Make first-time node setup work from a download

This ExecPlan follows [PLANS.md](../PLANS.md).

## Purpose / Big Picture

A reader can open an extracted Oya Node release, choose agent-first or human-first instructions, and understand what runs locally, what hosting costs require approval and what a successful test looks like. A coding agent can use the same folder without cloning the repository.

## Progress

- [x] 2026-12-13 21:21Z Traced the landing page links, deployment skill, role guides, publisher and archive checks.
- [x] 2026-12-13 21:23Z Revised the setup choices, prompts, role instructions and technical reference.
- [x] 2026-12-13 21:25Z Packaged the entry points and skill from the release commit and updated the verifier.
- [x] 2026-12-13 21:29Z Exercised both paths from a test archive, checked compatibility and reviewed the proposed changes.

## Surprises & Discoveries

The landing page links directly to the prompt and Keychain sections at the release tag. The existing archive contains the guides but omits the skill the prompt names. The role guides create a fresh folder during download, which can collide with an already extracted copy. Older upgrade helpers reject unknown public files.

## Decision Log

2026-12-13, Codex. Keep the two landing page anchors stable. Give the download a short README linking to both paths. Keep the deployment skill self-contained in the release and apply repository contribution rules only in a checkout. Allow only the new public files by exact path and explain how to select a compatible helper.

## Outcomes & Retrospective

The guides give readers a ready-to-paste prompt, a manual path and separate Keychain operations. Both role guides explain how to reuse the verified download. The new archive test first failed on the missing README and caught a combined start and stop example. After correction it passed without the source checkout. All 733 production node tests and five landing page tests passed. Local checks covered 88 documentation links, the landing page guide targets and syntax for 28 shell examples. Publication follows a separate release.

## Context and Orientation

The worker runs locally and retrieves jobs from an HTTPS inbox. The agent follows `skills/deploy-node/SKILL.md` and the operator guides under `node/production/`. The release script creates an archive of public files. The upgrade helper checks each name and the release verifier requires the complete list.

## Plan of Work

Start with `deploy-with-agent.md` and `run-locally.md`. Check the human instructions against `host-inbox.md` and the skill. Then update `scripts/publish-image.sh`, `scripts/upgrade-node.py` and the packaging tests under `node/production/`. Verify a simulated release end to end through extraction.

## Concrete Steps

From the repository root, run `bash -n node/production/scripts/publish-image.sh` and `node --test landing-page/release.test.mjs node/production/test/{publish-image,release-node,upgrade-node,keychain-worker}.test.mjs`. Expect a clean shell syntax check and passing tests. With the production dependencies installed, run `npm --prefix node/production test` for the full unit suite. Use a resolved temporary directory for TMPDIR on macOS. Run `git diff --check origin/main` before review.

## Validation and Acceptance

Extract the simulated release and check that both paths, both prompts, the skill, role guides and landing page anchors resolve within it. Check default Ledger and explicit IPFS-only guidance, separate Keychain commands, version selection and rejection of unexpected files. Tests use simulated Docker and network responses and local loopback. They need no credentials, contract deployment or public message.

## Idempotence and Recovery

Tests use disposable directories. Correct failures in the PR and rerun them. Release changes take effect on the next published tag. Existing releases stay immutable.

## Artifacts and Notes

The test archive contains a versioned `README.md` and `skills/deploy-node/SKILL.md`. The upgrade tests reject adjacent unlisted files. Keep test archives and operator records outside Git.

## Interfaces and Dependencies

Node.js 24, Bash, Git, tar and Python 3 run the fixture tests. The publisher and `PUBLIC_FILES` in the upgrade helper must agree. The site builds links from the selected release tag.
