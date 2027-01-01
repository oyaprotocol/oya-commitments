# Update ws in four npm installs
## Purpose / Big Picture
Keep WebSocket users on maintained patches in both installed major lines.
## Progress
- [x] 2026-12-30 23:00Z Confirm four affected trees.
- [x] 2026-12-30 Refresh locks and test all four installs.
- [x] 2027-01-01 19:00Z Recheck all five audits after #366 merged.
## Surprises & Discoveries
WalletConnect also resolves a nested 7.x copy.
## Decision Log
Use 8.23.4 and 7.5.16 to cover all four advisories. Keep WalletConnect within ^7.5.1.
## Outcomes & Retrospective
Passed 860 node tests, 63 runner scripts, the default module test, frontend tests and build. All five audits are clean. Node resolution does not establish browser bundle exposure.
## Context and Orientation
agent, agent-library, frontend and node/production install ws independently. ethers and viem pin older copies.
## Plan of Work
Update each package.json override and package-lock.json. Refresh the nested frontend lock within range.
## Concrete Steps
Run npm install --package-lock-only --ignore-scripts then npm ci --ignore-scripts and npm audit --package-lock-only in each. Run npm test except in agent-library, where node agents/default/test-default-agent.mjs exercises the default agent. Run npm run build in frontend.
## Validation and Acceptance
Run `node agent/scripts/validate-agent.mjs --module=default`. Require clean lockfile audits, successful tests and builds.
## Idempotence and Recovery
Repeat clean installs from locks. Revert the dependency change as a unit if needed.
## Artifacts and Notes
Check git diff --check and verify registry integrity values.
## Interfaces and Dependencies
Use npm overrides only for ws 8.x below 8.23.4. Check Node resolution apart from bundled code.
