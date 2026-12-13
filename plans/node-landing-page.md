# Publish the Oya Node download page

This ExecPlan follows [PLANS.md](../PLANS.md).

## Purpose / Big Picture

Visitors on phones and desktops should be able to find the current node archive and instructions for running a node on macOS or Linux. Each visit should reflect new stable releases without a website edit.

## Progress

- [x] 2026-12-13 18:01Z Reviewed the supplied HTML, setup guides, current release and Pages settings.
- [x] 2026-12-13 18:03Z Adapted the page, added the Pages workflow and passed three offline tests.
- [x] 2026-12-13 18:15Z Checked the site in Chrome at five widths and prepared it for pull request review.
- [x] 2026-12-13 18:42Z Added ARM setup guidance and verified all four setup links against the selected release and fallback pages.

## Surprises & Discoveries

The HTML already looks up the latest release, but accepts any archive with a similar name. The release workflow publishes a versioned archive and two text files. GitHub reports Pages is disabled.

The source guides can look up the latest release at install time. The archive contains guides with version-specific commands prepared by `node/production/scripts/publish-image.sh`.

## Decision Log

2026-12-13, Codex. Keep the browser lookup and use ordinary links to the latest release as a fallback. This keeps the page independent of the publication workflow. Isolate the static assets in `landing-page/public` so Pages publishes only the website.

2026-12-13, Codex. Use the same validated tag for the archive, checksum and setup guides so changes on main cannot get ahead of the selected download. Keep links to main in the static HTML.

## Outcomes & Retrospective

The static page follows the current node download and includes three setup steps. All four offline tests passed. Chrome confirmed the guide links and section anchors at `node-v0.6.0` and the fallbacks with either the API or scripts blocked. The first Pages deployment and public URL check remain for after review.

## Context and Orientation

`frontend/` is a separate wallet application. The new site needs no package install. Follow `node/production/run-locally.md` for manual setup and `node/production/deploy-with-agent.md` for assisted setup. The release tag format comes from `node/production/scripts/upgrade-node.py`.

## Plan of Work

Preserve the supplied layout, logo, theme switch and both download buttons. Check the stable tag and its corresponding uploaded archive before updating the buttons, release date and notes link. Test this independently of the network. Add a workflow that tests pull requests and publishes reviewed files from main after Pages is configured.

## Concrete Steps

From the repository root run `node --test landing-page/release.test.mjs`. Expect all tests to pass. Run `python3 -m http.server 8000 --bind 127.0.0.1 --directory landing-page/public` and open the loopback server on port 8000. Stop the server with Ctrl+C after previewing.

## Validation and Acceptance

Check narrow and wide screens, theme persistence, both download links and navigation. Verify the current archive against GitHub and test a different version, rejected metadata and an unavailable API. Review the workflow permissions and run `git diff --check origin/main` from the repository root. Public deployment follows review.

## Idempotence and Recovery

The tests and preview are repeatable. Select GitHub Actions as the Pages source, then run the landing page workflow on main. Check the resulting Pages URL. To recover, revert the site change on main and redeploy. Manage domain changes separately.

## Artifacts and Notes

Only the public directory goes into the Pages artifact. Keep browser previews outside the site. The offline tests cover a release change, incomplete or mismatched assets, API errors and the static links.

Chrome rendered the project subpath at 320, 390, 768, 1280 and 1440 pixels without horizontal scrolling. Both links resolved to the published v0.6.0 archive, the notes link matched its tag, and blocking the API restored both fallback links. The theme persisted across reloads.

## Interfaces and Dependencies

Use Node.js 24 for tests. Read the public GitHub releases/latest endpoint for oyaprotocol/oya-commitments. A tag of the form `node-vMAJOR.MINOR.PATCH` selects `oya-<tag>.tar.gz`. Only the deployment job needs Pages write access and permission to request a GitHub identity token.
