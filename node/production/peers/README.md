# Testnet peer registry

`testnet-directory.json` is the public address book maintained through reviewed PRs to `oyaprotocol/oya-commitments`. We trust the addresses and endpoints accepted into this repository. Enroll only real nodes with confirmed public routing information.

Each entry contains the node's public Ethereum `nodeAddress`, its HTTPS `url` ending in `/v1/jobs`, and its inbox `target` (the destination name required by the existing signed-job protocol). For example, **not an enrolled node**:

```json
[
  {
    "nodeAddress": "0x1111111111111111111111111111111111111111",
    "url": "https://node.example/v1/jobs",
    "target": "example-node"
  }
]
```

To add, remove or update a node, edit the list and open a normal PR. Include only public routing information, never keys, worker tokens or private service URLs. There are no registry revisions, hashes, enrollment proofs or custom CI gates.

## Load the bundled list

From the repository root or the root of an extracted deployment bundle, with Node.js 24:

```sh
node node/production/scripts/peer-directory.mjs
```

This loads the included list by default and prints JSON. To read another copy:

```sh
node node/production/scripts/peer-directory.mjs list ./testnet-directory.json
```

No dependency installation is needed. Release bundles include the registry, this guide and the helper. The bundled list reflects that release and may lag upstream; older releases without the helper can use a current source checkout. Use the updated upgrade helper for bundles containing these new public files.

## Identify Mycelium senders

From the same directory, run `node node/production/scripts/peer-directory.mjs mycelium` to print the public addresses marked `"mycelium": true` in the bundled list. Pass a reviewed snapshot as a final argument to inspect that file instead. The helper accepts regular files up to 1 MiB and snapshots of at most 1,000 entries. An empty array means no sender is designated in that copy. Omitted and false markers are unmarked. A non-boolean marker or ambiguous address makes the lookup fail without printing a partial list.

To accept probes from a designated sender, an operator can explicitly add its address to `allowedSigners` on **both** the inbox and worker. This permits publication and, in Ledger mode, gas expenditure. The lookup itself is local and read-only. It does not start a daily check. Enabling `peers.registryFile` instead grants all members, not just Mycelium senders.

## Fetch the updated list

Once this feature is merged into upstream `main`, new or existing operators can retrieve the current list with:

```sh
node node/production/scripts/peer-directory.mjs fetch
```

`fetch` reads only the fixed official GitHub source, with a ten-second timeout, a 1 MiB response limit and no redirects. It prints the list only after a successful HTTP response and basic JSON/record checks. It does not contact listed nodes. Exit codes are 0 for success, 1 for loading failure and 2 for incorrect arguments.

To save a refreshed copy without losing an existing copy on a failed download, run this from the directory where you keep the public registry:

```sh
# Set this to your checkout or extracted bundle root.
OYA_SOURCE=/path/to/oya-source
candidate=$(mktemp ./testnet-directory.XXXXXX) && {
  if node "$OYA_SOURCE/node/production/scripts/peer-directory.mjs" fetch > "$candidate"; then
    mv "$candidate" ./testnet-directory.json
  else
    rm -f "$candidate"
    false
  fi
}
```

The command itself writes no files; the shell saves and replaces the public list. Retry a failed fetch later or continue using the previous copy.

## Send to one chosen node

Use the [chosen-node sender](send.md) with `send RECIPIENT TEXT_FILE` to sign as the node selected by `OYA_LOCAL_DIR`, automatically select its configured or bundled registry, and save one ordinary job before submitting it. Retry/status reuse the saved destination without loading a key. The same functions are importable by automation.

## Routing is separate from authorization

Loading or fetching this address book does **not** change `allowedSigners`, node keys, configuration or running services. Operators may explicitly enable [peer publication reception](receive.md) using an installed snapshot on both inbox and worker. That opt-in adds all members to effective publication authorization while preserving explicit local grants. The guide also covers offline preparation and explicit one-shot submit/status commands.
