# Check host node status without a key

Use Node.js 24 or newer on macOS or Linux. From a checkout or an extracted release bundle containing this command:

```sh
node node/production/scripts/operator-node.mjs status --profile "$OYA_LOCAL_DIR/operator.json"
```

Status needs no Docker, host npm installation, environment-secret file, Keychain access, RPC or IPFS connection. It observes the selected local health endpoint; it does not preflight all runtime settings or prove upstream availability.

## Watch health in a browser

Run `node node/production/scripts/operator-view.mjs --profile "$OYA_LOCAL_DIR/operator.json"` and open the printed loopback URL on the same device. The page refreshes every five seconds and shows the selected identity, validated health state and time of the last check. An unreachable endpoint is not proof the node stopped.

The node role comes from the profile: a `direct` node accepts requests directly, while a `worker` polls an inbox for jobs. The inbox queue (target) is the configured name of the queue the worker polls. Direct nodes have no queue row.

The viewer reads the profile at startup. Press Ctrl-C to stop it or restart after changing configuration. Other processes on the same host can read the page while it runs.

### Allowed and turned-away senders

For workers, the health page also has a **Senders (private to this computer)** section. **Allowed senders** lists `allowedSigners` from the node JSON. Publishers added through a peer directory are not listed. **Turned away** asks the inbox, at most once a minute, which senders it refused since it last started. It sends one authenticated `POST /v1/worker/rejections` to the worker's inbox URL. A sender address appears only when its signature proved it. Other refusals are counted as unverified. The section works only when the profile sets `inboxTokenFile`. Without it, the viewer never reads the token and says so. If the inbox cannot be asked, the section says **Unavailable** and the rest of the page still works.

### Inspect recent Ledger logs

Open **Recent Ledger logs** from the health page to see up to 32 indexed `Log` events from the selected Ledger, newest first by block and log index. A transaction can emit several events: their transaction hashes match, but their log indexes differ. The count is the number shown, not a historical total.

While open, the logs page refreshes every 30 seconds. The viewer shares each result for 30 seconds, including failures. On Ethereum mainnet (chain 1) and Sepolia (11155111), a fresh check sends the public Ledger address and event topic to the chain’s fixed Blockscout index. It reads one page without using your RPC endpoint or authorization. Watching health alone does not query the index. IPFS-only nodes show **Not applicable**.

Blockscout may lag the chain. **No matching Ledger events returned** means the page contained no matching event and the index supplied no continuation. **Partial result** means this page contained fewer than 32 matching events (possibly zero) and the index indicates another page exists. **Ledger index unavailable** means the events are unknown, not absent. Check the selected chain first: other chains have no configured index. On a supported chain, wait for the next refresh to retry.

![Recent Ledger logs showing three synthetic events from a partial Blockscout page](../../docs/images/recent-ledger-logs.png)

## Private profile

Keep `operator.json` outside Git in an owned mode-0700 directory, with file mode 0600. Profile and configuration files must be regular files, not symlinks. Start from [operator.example.json](operator.example.json), preserve any existing profile, and replace the public-address placeholder with the dedicated node address recorded at installation. Do not derive it by unlocking a key for status.

Version 1 accepts exactly these fields:

| Field | Meaning |
| --- | --- |
| `version` | Integer `1`. |
| `role` | `worker` or `direct`. |
| `nodeConfig` | Existing public node JSON. |
| `workerConfig` | Existing worker JSON, required only for workers. |
| `healthUrl` | `/healthz` on `127.0.0.1`, `::1`, or `localhost`, using HTTP or HTTPS. No credentials, query or fragment. `localhost` is pinned to `127.0.0.1`. |
| `nodeAddress` | Expected nonzero public Ethereum address, required only in Ledger mode. |
| `balanceRpc` | Optional Ledger RPC URL and authorization for balance queries. See below. |
| `inboxTokenFile` | Optional, workers only: an owner-only (mode 0600) file holding the worker token, used to show turned-away senders. See below. |

Relative config paths resolve against the profile directory, not the current working directory. Mode, chain, Ledger and operation timeout use the runtime's public settings projection and defaults. The target comes from worker configuration. Runtime startup still validates full configuration, including address checksums and authorization. Status compares public addresses case-insensitively. For direct nodes, set `role` to `direct` and omit `workerConfig`. For IPFS-only mode, omit `nodeAddress` and keep Ethereum settings out of node JSON. Keep signing keys and runtime credentials out of the profile.

The local port must reach the worker/direct node, not the inbox. Keep its Docker port mapping bound to loopback. A successful identity match is a local observation, not cryptographic attestation: a process controlled by the same host user can impersonate health.

Scope the environment selector to the status command so later upgrade commands retain their saved Compose environment:

```sh
OYA_OPERATOR_PROFILE="$OYA_LOCAL_DIR/operator.json" \
  node node/production/scripts/operator-node.mjs status --json
```

If you previously exported `OYA_OPERATOR_PROFILE`, run `unset OYA_OPERATOR_PROFILE` before upgrading.

`--profile` overrides the environment selection. JSON always contains `version`, selected public `role`, `mode`, `target`, `chainId`, `ledgerContract`, `nodeAddress`, and observation fields `reachable`, `verified`, `healthy`, `status`, `message`. Inapplicable identity fields are null. Paths, endpoint URLs, arbitrary health fields, job results and exception details are omitted.

### View incoming Ledger transactions

Choose **Incoming transactions** in the Ledger row. On Ethereum mainnet or Sepolia, select **Load incoming transactions** to send the public Ledger address to that chain’s Blockscout index. Health refreshes and opening the form do not contact Blockscout. No RPC configuration, explorer key or node credentials are needed.

The list shows up to ten recent direct transactions in the order Blockscout reports. Select a hash to open its details on the matching Etherscan site. The index can lag the chain; an empty list means the index reported no transactions. A timeout, invalid response or unavailable index is shown separately. Load again to retry.

### Read the native balance

Run `node node/production/scripts/operator-node.mjs balance --profile FILE --json`. For a Ledger installation, set `rpcUrl` explicitly in the selected node JSON. Use HTTPS, or HTTP on loopback. The query checks the chain ID before sending the public node address. It reports exact decimal `balanceWei` and `blockNumber` plus `observedAt` (local UTC observation time). The block is not a finality guarantee.

For an authenticated RPC service, set `balanceRpc` in the private profile to an object containing `url` and `authorization` (the full read-only Authorization header value). The URL must exactly match the configured `rpcUrl`. Do not put the header on the command line.

Zero is an observed balance. A timeout, wrong chain or invalid reply returns exit 1 and a null balance. An IPFS installation returns `not_applicable` without contacting RPC. Invalid configuration returns exit 2. The command neither unlocks the node key nor uses the runtime’s authorization header.

For offline gas caps from the same selected installation, use [`gas-policy`](gas-policy.md) instead of `status`.

### Compare the selected address with the testnet registry

Choose **View public registry** in the health table. The viewer fetches the current [public testnet address book](peers/README.md) from the official repository and marks the selected node address if it is listed. An IPFS-only profile can still browse the table. Entries are routing information, not a check that a node is online or authorized by your installation.

Watching health does not fetch the registry. Reload the registry page for a fresh read. Concurrent reads share one download, limited to ten seconds and 1 MiB. An unavailable list is reported as an error rather than an empty table. Listed endpoints are displayed as text and are never contacted.

## Results and recovery

- Exit **0**: matching direct `ready`/`busy`, or matching worker `idle`/`processing` with a fresh poll.
- Exit **1**: unhealthy, unreachable, malformed, mismatched or unverified observation. Unreachable does **not** prove the process is stopped.
- Exit **2**: invalid arguments, profile permissions or public configuration.

The request, including its body, has one five-second deadline, a 64-KiB response limit and no redirects. Worker polls must be younger than `operationTimeoutMs + 60000` milliseconds. Timestamps more than five seconds ahead are rejected. Check clock synchronization for `future` and worker logs for `stale`, `retrying` or `inbox_unavailable`. Starting, shutting down and explicitly reported stopped states remain distinct. Reconcile a prior transaction for `transaction_outcome_unknown`, or durable batch state for `batch_blocked`, before restarting or retrying work.

If a Ledger worker omits its public execution identity, status returns `legacy_unverified` and exits with code 1. Check the running image and configuration before relying on its health response. Status leaves installation records and private settings unchanged.
