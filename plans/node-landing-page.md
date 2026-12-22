# Publish the Oya Node download page

This ExecPlan follows [PLANS.md](../PLANS.md).

## Purpose / Big Picture

Visitors should get direct downloads, a release date, matching guides and a checksum link even with JavaScript disabled. GitHub Actions should refresh the HTML after each verified node release. The browser should load the page and its fonts from one site and honor the visitor’s saved theme before it paints the page.

## Progress

- [x] 2026-12-13 18:42Z Adapted the design, added ARM guidance and tested the initial browser-based release lookup on PR #322.
- [x] 2026-12-13 19:03Z Identified the publisher’s version checks and verified the Lato archive against its published SHA-512 digest.
- [x] 2026-12-13 19:07Z Generated static release HTML, served the fonts locally and applied the theme early.
- [x] 2026-12-13 19:09Z Tested offline and against the public release and inspected the rendered site.
- [x] 2026-12-13 19:10Z Connected publication to Pages and documented the independent site rebuild.
- [x] 2026-12-13 19:12Z Reviewed the workflow permissions, verified the packaged site and prepared the changes for PR #322.
- [x] 2026-12-13 19:35Z Separated Keychain and persistent-file startup instructions in step three. Verified both paths and the versioned helper link in Chrome with and without JavaScript.

## Surprises & Discoveries

The repository publishes with GitHub’s built-in token. [GitHub’s event rules](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow) prevent that publication from triggering a separate release listener. The source guides can resolve a newer version at install time, so the page also directs readers to the archive’s version-specific commands.

## Decision Log

2026-12-13, Codex. The first implementation resolved the latest release in the browser and kept fallback links. Replace that lookup with a build step so the links work identically without scripts. Use the same Pages workflow for site changes, manual rebuilds and verified releases. A failed build must leave the existing deployment in place.

2026-12-13, Codex. Keep the three Lato weights and their license in the static assets. Only theme selection needs JavaScript. A saved Light or Dark setting takes effect before the stylesheet loads. Auto follows the device.

## Outcomes & Retrospective

The build resolved `node-v0.6.0` from GitHub. All 41 site, publisher and packaging tests passed. Chrome loaded the generated site under the repository subpath at widths from 320 to 1440 pixels. Both buttons and the guide sections were available with scripting disabled. All three fonts loaded locally. Both saved themes took effect before the first frame. Public deployment and domain changes follow review.

## Context and Orientation

The wallet application in `frontend/` is independent. The page uses `node/production/run-locally.md` and `node/production/deploy-with-agent.md`. The publisher in `node/production/scripts/release-node.mjs` defines the stable version format, asset names and GitHub client. A release tag identifies one published version, such as `node-v0.6.0`.

## Plan of Work

In `landing-page/`, render `index.template.html` and copy `assets/` to the generated `public/` directory. Check GitHub’s latest stable release and exact uploaded archive before rendering. Update `.github/workflows/node-landing-page.yml` to build and deploy only trusted main builds. Call it from `.github/workflows/release-node.yml` after successful publication and verification, excluding previews. Document how to enable Pages and rebuild independently.

## Concrete Steps

From the repository root run `node --test landing-page/release.test.mjs node/production/test/release-node.test.mjs node/production/test/publish-image.test.mjs` for offline checks. The packaging tests need loopback access. On macOS, use a resolved directory path for `TMPDIR` so the extracted command can identify its entry point.

Run `node landing-page/build.mjs` with public GitHub access and expect the current node tag. Run `python3 -m http.server 8000 --bind 127.0.0.1 --directory landing-page/public` and open the loopback server on port 8000. Stop with Ctrl+C when finished.

## Validation and Acceptance

Test two versions, an unexpected tag, drafts, missing or mismatched archives and failed lookups. Check the generated page without scripting, verify all five guide links and section anchors, and inspect font requests. Confirm step three directs Keychain users to the helper before showing the Compose command for workers with a persistent token file. With scripting enabled, check that a saved preference overrides the device before first paint. Review the workflow conditions and permissions and run `git diff --check origin/main` from the repository root.

## Idempotence and Recovery

Rebuilds are repeatable. Enable GitHub Actions as the Pages source, then run Node landing page on main and check the deployment URL. If the website fails after publication, fix the problem and rerun only Node landing page. The node release is already public.

## Artifacts and Notes

Only the generated directory belongs in the Pages artifact. Keep browser previews and build output out of Git.

## Interfaces and Dependencies

Use Node.js 24 without installing dependencies. Actions can read public release metadata with the repository token. The caller passes the verified tag as an expected value and grants the reusable workflow the permissions needed for its separate read-only build and Pages deployment jobs.
