# Send to one chosen node

Use a runtime image or source checkout containing `src/peers/client.mjs`. The receiver must authorize your signing address on both its inbox and worker through explicit grants or [registry reception](receive.md). This sends an ordinary publication request: content can become public and the receiver's worker can spend gas to log it. An address-book entry is routing information, not evidence of service ownership or authorization.

## Send as the installed node

Use the existing local-worker installation selected by `OYA_LOCAL_DIR` (an absolute path outside the checkout). Restore that setting from your trusted installation record in a new terminal. With Node.js 24 and locked `node/production` dependencies installed, run from the repository root:

```sh
node node/production/src/peers/client.mjs send RECIPIENT TEXT_FILE
```

`RECIPIENT` is the chosen node's Ethereum address, not a URL or a name. `TEXT_FILE` is resolved from your current directory. The command uses:

- **Identity:** `$OYA_LOCAL_DIR/node.env`, with the existing literal `OYA_NODE_PRIVATE_KEY`. Both message and request signatures are made as the node itself. Agent keys, worker tokens, Keychain and ambient key variables are not consulted. Missing or invalid node credentials fail closed; no identity is generated. This signs a message, not an Ethereum transaction.
- **Registry:** `peers.registryFile` from `$OYA_LOCAL_DIR/worker.json`, resolved relative to that directory. When `peers` is absent from valid worker settings, use the public `peers/testnet-directory.json` packaged with this checkout/image. An invalid configured snapshot never falls back. No list is fetched automatically. The bundled list can be empty or older than upstream; review and install a snapshot using the [registry guide](README.md). Enabling `peers` in worker settings also enables registry-based reception, so preserve your authorization policy rather than adding it just to choose an outgoing list. Use the explicit interface below for an independent outgoing snapshot.
- **Recovery:** `$OYA_LOCAL_DIR/peer-outbox/REQUEST_ID.json`, created exclusively with mode 0600. The managed directory is mode 0700. Its creation, the file, and its parent are synchronized before the single HTTP request. The result includes the absolute `savedFile` path, including for unknown delivery. A `save_failed` error includes the intended path, which may be absent, partial or complete.

The selected installation, secret file and existing outbox must belong to the current user and have no group/other permissions. Secret symlinks, hard links, nonregular files, symlinked installation/outbox entries and malformed or duplicate secret entries are rejected. Worker settings are bounded to 1 MiB and secrets to 16 KiB. Only the identity and peer-selection fields are needed; the command does not validate or start the full worker configuration. Use trusted parent directories: these checks do not defend against another process running as your user or root.

The receiver must authorize the **node's public address**, rather than a separate agent address. Nodes without an existing node identity (for example an IPFS-only installation with an empty `node.env`) cannot use this shortcut. Installations with different credential layouts should use the explicit interface without copying credentials into this layout just for sending.

After an uncertain result, use `status SAVED_FILE`, then explicitly choose `retry SAVED_FILE`. If the process exits before printing its result, inspect `peer-outbox` to find the saved request. Never rerun `send` as recovery: every deliberate new send creates a new request. Keep recovery files until the outcome is reconciled; there is no automatic resend or cleanup.

## Finite publication diagnostic

This is an explicit execution command, not a read-only health probe. It submits ordinary signed publication jobs as the selected installed node and can cause public content and receiver gas expenditure. Obtain authorization for the recipient and endpoints first. From the repository root:

```sh
node node/production/src/peers/client.mjs test --execute RECIPIENT TEXT_FILE EVIDENCE_SETTINGS COUNT TIMEOUT_MS
```

`TEXT_FILE` has the same exact-byte requirements as `send`. `COUNT` is an integer from 1 to 20. `TIMEOUT_MS` is the total run budget, 1 to 600000 milliseconds, including submission, polling and evidence. The explicit JSON settings file uses the existing [Ledger evidence settings](../inbox-api.md#verify-ledger-evidence):

```json
{
  "chainId": 31337,
  "ledgerContract": "0x1111111111111111111111111111111111111111",
  "rpcUrl": "http://127.0.0.1:8545",
  "ipfsUrl": "http://127.0.0.1:5001",
  "timeoutMs": 30000,
  "requestTimeoutMs": 10000
}
```

The addresses and ports above are placeholders for disposable local services. Replace them with explicitly approved settings. Optional `rpcAuthorization` and `ipfsAuthorization` are read only from this file. Protect it outside Git. No endpoints or credentials are inferred from status responses. HTTPS is required off-host. The CLI reads at most 64 KiB of settings. Inbox requests retain their ten-second deadline and 128 KiB response limit. Evidence requests have the settings' per-request and evidence deadlines and the same response cap, all within the total run deadline.

Only one job is outstanding. After one durable save and one submission, the command queries ordinary status immediately and then at one-second intervals, at most 120 observations per job. Only `logged` with a valid CID and transaction hash triggers independent verification. `published` is insufficient for this Ledger-only diagnostic. Failed/expired jobs, missing or malformed status, lost acknowledgement, any deadline, and unavailable or mismatching evidence stop the entire run. Nothing is automatically resubmitted or replaced. Another job is created only after the previous one verifies. Import callers may choose polling intervals of 250–10000 milliseconds and 1–120 observations.

Verification checks the configured chain and Ledger contract, a successful receipt and its current block identity, exactly one nonremoved event matching the recipient and CID, raw-CID byte integrity, and the SHA-256 digest of the original signed message in the publisher's fixed `text`, `signer`, `signature` serialization. It does not accept a different valid signed message merely because its remotely reported CID is self-consistent. Ambiguous matching logs fail. The same transaction/log pair cannot count twice within a run.

For a non-raw CID, `test` and `status --checklogs` report `evidence.status: partial` when the event and signed message match. The verifier cannot check the retrieved bytes directly against that CID. `test` stops the run without counting the job as verified or sending another request.

The JSON summary contains `outcome`, `reason`, `requested`, `verified`, `elapsedMs` and bounded `jobs`. Each entry retains `savedFile`, submission `admission`, latest `reported` status, poll count and independent `evidence`. `exactMessage: verified` means the saved signed message and expected event passed these checks. Exit 0 requires every requested iteration to verify. Exit 1 means stopped/unknown/failed evidence or cancellation. Exit 2 means invalid local input or a local failure, retaining completed results when available. Text, signatures, keys, authorization and raw error bodies are omitted. Recovery paths make output private operational data.

Evidence is a provider snapshot, not finality, named-peer storage, or a proof that this particular outer request caused an event. The ordinary message signature does not include the job request ID; identical signed text can have historical matching events. Use fresh diagnostic text to distinguish a new run, and do not infer fresh publication merely from an old matching message. A gateway retrieval proves availability through that gateway only.

SIGINT or SIGTERM cancels network observation and prevents further sends. It cannot cancel work already admitted by the recipient. Every saved request remains in `peer-outbox`, including partial files after a persistence failure. If the process is killed before reporting, inspect that directory. Do not rerun `test` to resolve uncertainty: use `status SAVED_FILE` and deliberately reconcile each original job. This command has no automatic cleanup.

The packaged image uses the same entrypoint: `oya_peer test --execute RECIPIENT /private/text.txt /private/evidence.json 1 60000`, using the helper below. Container loopback refers to the container, not the host.

## Explicit low-level interface

With Node.js 24 and the locked `node/production` dependencies installed, run from the repository root:

```sh
node node/production/src/peers/client.mjs send REGISTRY_FILE NODE_ADDRESS KEY_FILE TEXT_FILE OUTPUT_FILE
```

Replace all five positional placeholders:

- `REGISTRY_FILE`: your installed, reviewed registry snapshot, an array of `{nodeAddress,url}` records with an optional `mycelium` flag. No registry is fetched automatically.
- `NODE_ADDRESS`: the explicit public Ethereum address of the chosen node. Missing or duplicate matches fail, even when duplicates have identical routing.
- `KEY_FILE`: your authorized sender's hex private key, in an owner-only file. It is used locally, not transmitted. No worker credential is needed.
- `TEXT_FILE`: nonempty ASCII text, at most 8,192 bytes and without NUL. Whitespace, including trailing newlines, is preserved exactly. A receiver may have a lower admission limit.
- `OUTPUT_FILE`: a **new** file in a private directory outside the checkout. The helper saves the original job and pinned destination exclusively with mode 0600 and synchronizes the file and parent directory before HTTP. Existing files are never overwritten.

The selected URL must end exactly in `/v1/jobs`, with HTTPS off-host, no credentials, query or fragment. Only loopback permits HTTP. The helper derives the origin from the URL and signs the lowercase recipient address as the job target. Confirm [receiver compatibility](README.md#address-routing-and-upgrades) before sending. Keep the reviewed registry separate from downloads awaiting review.

The signed job retains the ordinary protocol default deadline and the same independently signed inner message as every other sender. Reads are bounded: registry 1 MiB/1,000 entries, key 256 bytes, text 8,192 bytes, saved request 64 KiB. Network requests have the existing ten-second deadline and 128 KiB response limit, and reject redirects.

## Status and explicit retry

```sh
node node/production/src/peers/client.mjs status OUTPUT_FILE
node node/production/src/peers/client.mjs retry OUTPUT_FILE
```

Both commands use only the saved file. They do not reopen a key, reread the registry, regenerate request IDs or extend expiry. Changes to the installed registry cannot redirect a retry. `status` can query expired jobs while retained and currently authorized. `retry` refuses expired jobs locally. There is no polling, automatic retry or replacement request.

Keep the saved file after any failure. `delivery_unknown` means admission may already have occurred; first query status, then decide explicitly whether to retry the **same** file. A missing status or HTTP rejection does not prove that earlier work was never published. Do not create a fresh request to resolve uncertainty. If local saving or synchronization fails, nothing is sent, but a partial or complete output may remain; inspect and preserve it instead of blindly overwriting it.

Protect the file and its parent directory. The v1 signature binds the target, request ID, deadline and message, but not the URL or network. Status and retry use the original signed job and pinned origin, including named jobs saved before the upgrade. New files use a v2 wrapper that requires the signed target to match the pinned node address. Keep v1 files intact even if the queue name looks like an address. Never edit a saved file to redirect a request.

### Structured results

The CLI prints one sanitized JSON object, without message text, signatures, private keys, raw exceptions or response bodies. Simplified sends also return `savedFile`; its local pathname is recovery metadata, so treat command output as private operational data. Successful requests include `operation`, `saved`, `requestId`, `expiresAt` (Unix milliseconds), `nodeAddress`, `target`, `outcome`, `admission` and `execution`.

| Result | Meaning |
| --- | --- |
| `outcome: admitted`, `execution: queued` or `processing` | Receiver reported admission, not completed publication. |
| `outcome: status` | Status lookup returned a recognized state for the saved request. |
| `execution: published` or `logged` | Receiver reports completion. This is not independently verified storage availability or a Ledger proof. |
| `execution: failed` or `expired` | Receiver reports terminal failure/expiry. |
| `outcome: delivery_unknown` / `status_unknown` | No usable response, including timeout, disconnect, redirect or malformed response. Admission/execution are unknown. |
| `outcome: http_error`, `httpStatus` | Server returned an HTTP error. Admission/execution remain unknown; no response details are exposed. |
| `outcome: local_error`, `code` | Invalid arguments/input/saved file, expired retry or persistence failure. No HTTP request was made. |

Exit 0 means recognized admission/status except failed/expired execution. Exit 1 means remote error, unknown outcome or failed/expired execution. Exit 2 means a local error. Admission is not proof of logs or storage. Use the [existing Ledger evidence tools](../inbox-api.md#verify-ledger-evidence) and content retrieval for independent verification.

### Check a saved message against the Ledger

After a lost acknowledgement or an ordinary send, check the original saved file without submitting another job:

```sh
node node/production/src/peers/client.mjs status SAVED_FILE --checklogs EVIDENCE_SETTINGS
```

Use the same explicit [Ledger evidence settings](../inbox-api.md#verify-ledger-evidence) as the diagnostic. `reported` is the reply to one status query sent to the saved inbox. Only a `logged` claim with a valid CID and transaction hash triggers reads from the configured Ethereum RPC and IPFS service. A pending, IPFS-only, failed or unknown result has `evidence.status: not_checked`. There is no polling or resubmission.

`evidence.status: verified` means the configured chain shows one matching Ledger event in the reported transaction for the saved recipient, and the retrieved raw CID binds the exact signed message bytes. It does not establish that this particular request caused the event: another publication of the same signed message can match. It also does not establish finality or storage at the recipient. Exit 0 means verified, 1 means unverified, and 2 means invalid local input. Retry the status check using the same file if the peer or evidence service is unavailable. Protect both input files; the saved origin is routing metadata, and the settings can contain provider credentials.

### Keep a copy during the check

If the provider may go offline, save the first verified download. Choose an existing directory you own with mode `0700` on a trusted filesystem. In a container, mount that directory separately for writing. Keep the job and settings mounts read-only.

```sh
node node/production/src/peers/client.mjs status SAVED_FILE --checklogs EVIDENCE_SETTINGS --save PRIVATE_DIR
```

Read `backup` separately from `evidence.status`:

- `saved` or `already_saved` (exit 0): the signed message is in `PRIVATE_DIR/CID`. A new file uses mode `0600`. An existing file matched the verified CID and was left in place.
- `not_attempted` (exit 1): the check did not verify the message.
- `save_failed` (exit 2): verification succeeded, but the backup failed. The destination may still exist.

After a failure or interruption, keep the original request. If `PRIVATE_DIR/CID` exists, leave it in place.

If verification succeeded but the copy is missing, recover it from the original trusted `SAVED_FILE` without another download. From the repository root, use absolute paths and the CID from that verified result. This writes only the signed message, without a trailing newline, using the same private-directory and no-overwrite checks as `--save`.

```sh
(
  cd node/production || exit 1
  node --input-type=module - SAVED_FILE CID PRIVATE_DIR <<'JS'
import { createHash } from 'node:crypto';
import { assertCanonicalCid } from '@oyaprotocol/utils';
import { rawCidDigest } from './src/ledger-evidence.mjs';
import { loadSaved } from './src/peers/send.mjs';
import { saveContent } from './src/verify-ledger.mjs';

const [file, cid, directory] = process.argv.slice(2);
if (!directory) throw new Error('Expected a private directory');
const { text, signer, signature } = (await loadSaved(file)).job.message;
const content = JSON.stringify({ text, signer, signature });
const expected = rawCidDigest(assertCanonicalCid(cid, 'cid'));
if (createHash('sha256').update(content).digest('hex') !== expected) {
    throw new Error('CID does not match the saved message');
}
await saveContent(directory, cid, content);
JS
)
```

The recovery command prints nothing on success. A CID mismatch stops it before it writes a file. If you see an `Error` without a message, check that you own `PRIVATE_DIR` and its mode is `0700`. If `link` reports `EEXIST`, `PRIVATE_DIR/CID` already exists. Leave it in place and check it below.

Check either copy offline with the CID from the verified result and the original message signer:

```sh
node node/production/src/verify-ledger.mjs --check-message CID SIGNER_ADDRESS PRIVATE_DIR
```

This prints the message on success. A match confirms readable bytes, not that an interrupted write reached durable storage. Preserve a conflicting file and choose a different private directory. Keep the signed job private: only the message belongs in a backup.

## Extracted release bundle and image

For the simplified command, use the matching image and the existing selected installation. A reusable shell helper keeps each send to two arguments:

```sh
oya_peer() {
  docker run --rm --read-only --cap-drop ALL --security-opt no-new-privileges \
    --user "$(id -u):$(id -g)" \
    --mount "type=bind,src=$OYA_LOCAL_DIR,dst=/private" \
    --env OYA_LOCAL_DIR=/private --entrypoint node "$OYA_NODE_IMAGE" \
    /app/src/peers/client.mjs "$@"
}
oya_peer send RECIPIENT /private/text.txt
```

Use the reviewed digest in the matching bundle's `image.txt` for `OYA_NODE_IMAGE`. This mounts the selected private installation read/write so recovery can be saved; use only a trusted image. `worker.json` registry paths must be accessible inside the container; relative paths work when the snapshot is in the installation directory. `savedFile` is returned as `/private/peer-outbox/REQUEST_ID.json`, corresponding to the same path under the host's `OYA_LOCAL_DIR`. `oya_peer status /private/peer-outbox/REQUEST_ID.json` needs no signing credentials. For tighter recovery-only mounts, use the read-only saved-file example below.

Release bundles include this guide; executable modules and dependencies ship in the matching image. Use the reviewed digest from `image.txt`, and a private directory containing the reviewed registry, sender key and text. Set `OYA_NODE_IMAGE` to that digest and `PEER_PRIVATE_DIR` to the directory's absolute path. This command signs locally within the container and sends once:

```sh
docker run --rm --read-only --cap-drop ALL --security-opt no-new-privileges \
  --user "$(id -u):$(id -g)" --mount "type=bind,src=$PEER_PRIVATE_DIR,dst=/peer" \
  --entrypoint node "$OYA_NODE_IMAGE" /app/src/peers/client.mjs \
  send /peer/registry.json NODE_ADDRESS /peer/key.txt /peer/text.txt /peer/saved.json
```

Choose a fresh saved filename for each deliberately new request. The directory is writable so persistence can precede sending. Use only the intended input directory, not an installation directory containing unrelated credentials. Image loopback refers to the container, not the host. No real peer or onchain send is needed for local tests.

For subsequent operations, mount only the saved file read-only; the signing key is unnecessary:

```sh
docker run --rm --read-only --cap-drop ALL --security-opt no-new-privileges \
  --user "$(id -u):$(id -g)" \
  --mount "type=bind,src=$PEER_PRIVATE_DIR/saved.json,dst=/peer/saved.json,readonly" \
  --entrypoint node "$OYA_NODE_IMAGE" /app/src/peers/client.mjs status /peer/saved.json
```

Change `status` to `retry` only after deciding to resubmit the same request.

## Reuse from automation

From a source application with the production dependencies, import functions directly rather than scraping CLI output:

```js
import { sendFromNode, sendToPeer, peerJobStatus, retryPeerJob, PeerSendError } from './node/production/src/peers/send.mjs';

const result = await sendFromNode(nodeAddress, textFile);
// Later, after reviewing an uncertain result:
const status = await peerJobStatus(result.savedFile);
// An explicit operator/automation decision can call retryPeerJob(result.savedFile).
// Alternative for a deliberately new low-level send:
// await sendToPeer({ registryFile, nodeAddress, keyFile, textFile, outputFile });
```

The diagnostic is importable as `testNode` from `src/peers/test-loop.mjs`: pass `{nodeAddress, textFile, settings, count, timeoutMs, execute: true}` and optional `{env, signal, transport}`. It returns the same summary as the CLI. `signal` also works with `sendFromNode` and `peerJobStatus`. Only callers explicitly requesting `peerJobStatus(file, {evidence: true})` receive validated `cid` and `transactionHash` fields for a reported `logged` state; these fields remain unverified remote claims.

Local failures throw `PeerSendError` with a fixed safe `code` (`invalid_node_settings_or_input`, `invalid_input`, `invalid_saved_job`, `job_expired`, `save_failed`). `sendFromNode(nodeAddress, textFile, {env, transport})` accepts an optional environment object for an explicitly selected installation; by default it uses `process.env`. It never returns or persists the loaded key. Remote outcomes return the structured result above. The low-level functions accept an optional second argument `{transport}` with a Fetch-compatible function for testing. Production calls use the existing bounded inbox transport. The helper supplies no scheduler, fanout or retry policy; callers decide when to initiate a new request and must retain its saved file.
