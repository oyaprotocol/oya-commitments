# Testing and Common Commands

Choose checks for the area you are changing. Commands below run from the repository root; install that area's dependencies first using its linked guide. Operating a released node uses the [deployment acceptance checks](../node/production/deploy-with-agent.md#acceptance-before-handoff), rather than requiring a source development environment.

| Area | Setup and validation guide |
| --- | --- |
| Root Solidity application (`src/`, `script/`, `test/`) | Foundry commands below; initialize dependencies with `git submodule update --init --recursive`. |
| Ledger (`contracts/`) | [Separate Foundry project](../contracts/README.md#build-and-test): `forge build --root contracts`, then `forge test --root contracts --offline`. |
| Production node (`node/production/`) | [Install and validate](../node/production/README.md#install-and-validate) for Node.js tests; [Docker validation](../node/production/README.md#validate-the-docker-flow) for publication and inbox flows. Run `npm --prefix node/production run test:replication` for the [isolated Kubo transfer and recovery test](../plans/kubo-ledger-replication-execplan.md#concrete-steps). |
| Experimental node daemons | [Set up and run the focused daemon tests](../node/README.md#run-focused-tests). |
| Commitment agents | [Module validation and local harness](../agent-library/README.md#building-a-new-agentic-commitment), plus the selected module's tests. |
| Kernel libraries (`packages/`) | [Runtime tests](#kernel-runtime-tests) and [consumer type checks](#kernel-consumer-type-checks). For a release, also follow [archive validation](../packages/README.md#validate-a-release). |
| Web frontend | [Dependency tests and build](../frontend/README.md#dependency-validation). |

The node and package development guides use Node.js 24 as the validation baseline. The production node unit suite also needs Python 3 for mocked Keychain lifecycle tests and `openssl` for disposable HTTPS status certificates. Docker integration tests have additional service/tool prerequisites listed in their guide. No single command below tests every subsystem.

## Kernel runtime tests

The tests import the built packages. From the repository root, install the build tools and rebuild before running the same runtime suite as CI:

```sh
npm --prefix packages ci --include=dev
npm --prefix packages run build
node --test packages/*/test/*.test.js
```

## Kernel consumer type checks

After the [kernel build](#kernel-runtime-tests), run both CI checks below. They verify which arguments TypeScript callers can pass to the Ethereum and messages packages and what types they get back:

```sh
packages/node_modules/.bin/tsc -p packages/ethereum/tsconfig.type-test.json
packages/node_modules/.bin/tsc -p packages/messages/tsconfig.type-test.json
```

## Root Solidity project

```shell
forge build
forge test
forge fmt
forge snapshot
```

Add `-vv` for logs or `--mt <pattern>` to target specific tests.

These commands target the root Foundry project. They do not replace the `--root contracts` checks for Ledger. Follow [CONTRIBUTING.md](../CONTRIBUTING.md) and applicable `AGENTS.md` instructions for required checks and review.
