# Inbox API and recovery contract

For opt-in signed publication requests between registered nodes, see [peer reception](peers/receive.md). Enabling an installed registry grants all its members ordinary publication authority.

Version 1 uses JSON over HTTPS. It is implemented by `src/inbox/`, with PostgreSQL as the durable queue and execution journal. The supplied image has three entrypoints: `main.mjs` serves the inbox, `worker.mjs` polls and publishes locally, and `client.mjs` creates/submits/reads signed jobs. The synchronous `src/main.mjs` remains available separately.

## Agent endpoints

`POST /v1/jobs` accepts a signed envelope and returns HTTP 202 after database commit. This is acceptance, not IPFS or Ledger completion. `POST /v1/status` accepts the same envelope and returns its public status. Neither endpoint needs the worker token. They verify the inner message signature, outer request signature, and allowed signer. Status is available after expiry but still requires an authorized signer and the exact envelope; an ID alone is insufficient. Both use `Content-Type: application/json` and no redirects.

```json
{
  "version": 1,
  "target": "my-node",
  "requestId": "a4f282ce-7571-421e-9315-ce276a5f45fb",
  "expiresAt": 1790000000000,
  "message": {"text": "example", "signer": "0x...", "signature": "0x..."},
  "requestSignature": "0x..."
}
```

The timestamp above is illustrative; use a future Unix timestamp in milliseconds. Submission permits at most seven days into the future.

New client jobs default to exactly seven days (604800000 milliseconds). `prepare KEY_FILE TARGET TEXT_FILE JOB_FILE --expires-in SECONDS` selects 1–604800 integer seconds. The command prints the absolute signed `expiresAt` in Unix milliseconds. Existing signed jobs retain their original deadlines. Synchronize sender/inbox clocks: a sender clock ahead of the inbox can exceed the seven-day admission maximum. Choose a shorter lifetime when needed; never edit a signed deadline.

IDs are lowercase UUIDv4. `message.signature` is an Ethereum personal-message signature of the exact text. The outer signature uses the same signer and signs this UTF-8 string, with no trailing newline:

```js
'Oya inbox job v1\n' + JSON.stringify([
  target, requestId, expiresAt,
  message.text, message.signer.toLowerCase(), message.signature
])
```

Message text must be nonempty ASCII without NUL (`U+0000`) and at most 8,192 bytes under the default inbox limit. Status uses the 8,192-byte protocol ceiling even after admission `maxTextBytes` is lowered, with the same signature, current authorization and stored-envelope checks. PostgreSQL cannot store NUL in the inbox's `jsonb` payload; the API rejects it as `invalid_signed_job` before storage. The bundled client's `prepare` command rejects unsupported text before writing a signed job file; it preserves whitespace and trailing newlines in accepted text.

[Peer sends](peers/README.md#address-routing-and-upgrades) use the lowercase recipient address as the signed `target`. Ledger inboxes accept that address in addition to their local queue name. The worker verifies it against its own signer. IPFS-only installations require the exact configured name. Claims and queue inspection always use the local name. PostgreSQL keeps the original signed envelope under the local queue and request ID.

Use `signJob` in `src/inbox/protocol.mjs` or the bundled client to avoid encoding differences. The server rejects extra envelope/message fields. The stored payload fingerprint is independent of object key order. Exact re-submission under the same queue/ID returns the existing job. Different contents under that ID return 409. An expired submission returns 400; use status to inspect an already accepted expired envelope. Anyone possessing the complete signed file can replay/read that same request until access is revoked; keep it private before intended publication.

Public results contain request ID, state, attempts, timestamps, and available CID/transaction hash/result/error. They exclude leases, tokens, raw transaction bytes, and message content. States are `queued`, `processing`, `published`, `logged`, `failed`, and `expired`. `processing` may include `execution_retry` or `awaiting_reconciliation`. The attempt counter counts claims, including crash recovery.

## Find Ledger records to verify

To save authenticated bytes and retry gaps, see [Retain content from a range](discover-ledger.md#retain-content-from-a-range).

From the repository root, give the command the first and last block numbers (inclusive, in decimal) and your existing [verifier settings](#verify-ledger-evidence). For example:

```sh
node node/production/src/discover-ledger.mjs 1000 1099 evidence.json
```

For repeated discovery, set `OYA_LEDGER_EVIDENCE_SETTINGS` to the absolute path of your private verifier settings file. Then pass just the block range. A settings file on the command line always wins. Discovery does not search the working directory or load a node signing key.

If you already know the canonical CID (lowercase Base32 CIDv1 with a SHA-256 digest) but not the transaction hash, set `CID` to that identifier and use the Ledger’s CID index:

```sh
node node/production/src/discover-ledger.mjs --cid "$CID" 1000 1099 evidence.json
```

Discovery sends the indexed hash of the CID string to the configured RPC. Treat the lookup as visible to that provider. It can find a small number of matches even in a block too large to enumerate. Each returned position includes the expected `cid`; keep that field when verifying. Repeated claims have separate positions. The same response limit applies if the matching events alone are too large.

The command prints a JSON array in block and log order. Save one object from the array as `log.json` and run `node node/production/src/verify-ledger.mjs log.json evidence.json` to check its receipt and retrieve its content. Discovery reports candidate locations from your configured RPC. It does not contact IPFS. A matching log may contain unsupported content, and a chain reorganization may invalidate a candidate. An empty array means the RPC returned no matching logs for this query, not proof that history is complete.

Pass the full mined range. Discovery queries up to 1,024 blocks at a time under one scan deadline and prints results only after all queries succeed. If the provider refuses a range or the response exceeds the verifier’s 128 KiB limit, divide the range and retry. A failed query exits nonzero without printing partial results. If even a single block exceeds the limit this command cannot enumerate that block. Keep verifier settings private.

If the RPC reports one transaction hash at two different block heights, discovery and range retention stop before fetching content. A chain reorganization between queries can move a transaction to another block. Retry the full range. If the conflict persists, check the provider. Multiple logs from one transaction in the same block and separate transactions for the same CID are valid.

## Verify Ledger evidence

When all three expectations `cid`, `nodeAddress` and `contentSha256` are supplied, `logIndex` may be omitted. The verifier then requires exactly one matching nonremoved Ledger event in the receipt and returns its block-global index. Missing or ambiguous matches fail closed. This is the selection mode used by the [finite chosen-node diagnostic](peers/send.md#finite-publication-diagnostic). The JavaScript API also accepts a third `{signal}` argument to cancel bounded reads.

Verify a Ledger log from **any submitting application**, without an inbox, saved job, private key or node installation. Obtain the expected chain and Ledger address independently. Save a `log.json` identifying the transaction and its **block-global log index** (the receipt's `logIndex`, converted to a JSON integer, not its array position):

```json
{
  "transactionHash": "0xabababababababababababababababababababababababababababababababab",
  "logIndex": 7
}
```

Replace this illustrative hash/index with the real record. Optional `cid` and `nodeAddress` constrain the recorded CID and immediate Ledger caller. The caller may be a contract wallet; transaction sender/destination need not equal the event caller/Ledger. Optional `contentSha256` is a 64-character lowercase hex SHA-256 digest (without `0x`) of the exact expected retrieved bytes, obtained independently of the retrieval endpoint. This works for binary data and any payload format. For example, `shasum -a 256 expected.bin` computes that expectation; whitespace and serialization differences change it.

Create a private `evidence.json` with operator-approved endpoints:

```json
{
  "chainId": 11155111,
  "ledgerContract": "0xe6DeB4B3c31E15DBeA0f932830e2f20Ba2EddAa3",
  "rpcUrl": "https://rpc.example.com",
  "ipfsUrl": "http://127.0.0.1:5001"
}
```

From the repository root, with production dependencies installed:

```sh
node node/production/src/verify-ledger.mjs log.json evidence.json
```

`node node/production/src/inbox/client.mjs evidence log.json evidence.json` is an alias of the same job-independent verifier. Programmatic consumers import `verifyLedgerEvidence(record, settings)` from `src/ledger-evidence.mjs`. Neither interface reads inbox status or checks job association. A later node-specific adapter can supply independently known expectations.

To keep the verified bytes, run from a trusted working directory outside Git containing `log.json` and `evidence.json`. Set `VERIFY_LEDGER` to the absolute path of the checkout’s `node/production/src/verify-ledger.mjs`:

```sh
node "$VERIFY_LEDGER" log.json evidence.json --save
```

`--save` creates a private `oya-history/` directory there and saves the content under its canonical IPFS CID, without an extension. To use `--save DIRECTORY`, choose an existing directory you own with no group or other permissions (for example, `mkdir -m 700 archive`). Pass the directory itself, not a symlink, so you can recheck the same path offline. The filesystem must support hard links.

Only a `verified` observation saves content, without a second retrieval. The completed file has owner-only permissions and never replaces an existing entry. The command syncs the file before publishing and the parent directory after removing the temporary name. If directory sync fails, the destination may already exist but its persistence is unconfirmed. If the command refuses the directory or a write, sync or cleanup fails, it reports `stage: save`, `reason: save_failed` (exit 3). Check the directory path, ownership and permissions before retrying. An interruption can leave a private `.ledger-save-*` temporary file; remove it once the command has stopped.

### Recheck a saved file offline

Use a raw CID from a record you already trust, not a name discovered by listing the archive. From the directory containing `oya-history/`, set `VERIFY_LEDGER` to the path of the checkout’s `node/production/src/verify-ledger.mjs` and run:

```sh
node "$VERIFY_LEDGER" --check-saved "$CID"
```

Append an existing directory to check `DIRECTORY/CID` instead of `oya-history/CID`. Choose a private path under your control. The check reads at most 131,073 bytes to enforce the 131,072-byte save limit. It never creates a file or contacts Kubo or the chain.

| Exit | Meaning |
| --- | --- |
| 0 | `saved_match`: the local bytes match the trusted raw CID now. This does not prove past possession, chain inclusion or peer availability. |
| 2 | `cid_content`: the bytes differ. Preserve the file and verify a fresh retrieval separately. `invalid_cid` instead means the supplied identifier is not canonical. |
| 3 | `saved_unreadable`: missing, unreadable, oversized, symlink or nonregular entry. Check the directory and file before retrying. |
| 4 | `content_integrity_unsupported`: a non-raw CID does not directly hash the saved bytes. No file was checked. |

### Verify the author of a saved message

You can verify a signed message offline with the installed node image. Set `CID` to the trusted raw CID and `EXPECTED_AUTHOR` to the author’s Ethereum address. Obtain both independently of the file. Keep the exact bytes from Kubo in `oya-history/$CID`.

Use an image that includes `--check-message`. Set `OYA_NODE_IMAGE` and `OYA_NODE_PLATFORM` as in [local setup](run-locally.md#1-prepare-the-image-and-private-local-directory). From the directory containing `oya-history/`, mount only that private archive read-only. Keep keys outside it. The first line stops if the directory is a symlink.

```sh
test ! -L "$PWD/oya-history" &&
  docker run --rm --pull=never --network none --read-only \
    --platform "$OYA_NODE_PLATFORM" --user "$(id -u):$(id -g)" \
    --mount "type=bind,src=$PWD/oya-history,dst=/history,readonly" \
    --entrypoint node "$OYA_NODE_IMAGE" /app/src/verify-ledger.mjs \
    --check-message "$CID" "$EXPECTED_AUTHOR" /history
```

With a source checkout and production dependencies installed, use `VERIFY_LEDGER` from the previous section instead. Append a trusted directory to select a different archive:

```sh
node "$VERIFY_LEDGER" --check-message "$CID" "$EXPECTED_AUTHOR"
```

Exit 0 prints the verified `signer` and `text` as JSON. Keep this output private if needed. The command checks the CID, the node publisher’s exact JSON encoding, and the signature over the text using one bounded read.

On exit 2, check the reported reason. `invalid_expected_author` means the address you supplied is malformed. Correct it and retry. `cid_content` means the bytes differ from the expected CID. `publication_encoding` means the JSON is not in the publisher’s exact format. `invalid_signed_message` means the message or its signature is invalid. `signer_identity` means a different address signed it. No failure prints the message.

On exit 3, `saved_unreadable` means the verifier could not read the saved file. Check the archive path and file permissions. For `input_unreadable`, check the arguments and confirm that your image or checkout supports `--check-message`.

Non-raw CIDs exit 4.

The author can differ from the node that logged the CID. This offline check does not establish delivery to a particular peer or a Ledger event. Use `--check-saved` for arbitrary content.

### Correctness and availability levels

Reports use schema `version: 2` and distinguish these `checks`:

| Check | Meaning of success |
| --- | --- |
| `ledger: verified` | Expected RPC chain, successful receipt, exact transaction/log identity, emitting Ledger, ABI event/CID hash and optional expected caller/CID. The block fetched by number matches the receipt’s block hash and lists the transaction hash at the receipt’s `transactionIndex`. |
| `availability: available` | The selected Kubo returned a complete, bounded response body for the recorded CID during this observation. This is endpoint availability, not peer replication or durable pinning. |
| `content: verified` | Retrieved bytes match the raw CID SHA-256 digest and/or the independently supplied `contentSha256`. `contentVerification` names the performed comparison: `cid_sha256`, `expected_sha256`, or `cid_sha256_and_expected_sha256`. All applicable comparisons must pass. |
| `cidBinding: verified` | Retrieved bytes cryptographically match a raw CID. For non-raw codecs this remains `not_checked`, even when an independent expected-byte digest passes. |
| `semantics: not_assessed` | Always: byte identity does not establish the truth of arbitrary claims, application correctness, agent authorization, or a job-to-log association. |

The published Ledger decoder accepts canonical CIDv1 lowercase unpadded Base32 with a 32-byte SHA-256 multihash. Other representations, including CIDv0, fail validation; Ledger itself permits opaque strings, so this is a verifier format restriction. For the raw codec, `cat` bytes are hashed directly. For UnixFS/DAG-PB and other codecs, a cat response is not a root-block/DAG proof: supply an independent `contentSha256` to check expected bytes, or receive `partial` with `content: unsupported`. Kubo remains trusted for non-raw CID-to-content resolution. The verifier does not infer signatures or payload schemas from JSON.

| JSON `status` / exit code | Meaning |
| --- | --- |
| `verified` / `0` | Ledger identity, retrieval and the stated byte-integrity comparison passed; inspect `cidBinding` and `contentVerification` for the exact guarantee. |
| `mismatch` / `2` | Invalid input, malformed evidence, or contradictory identity, receipt/event, block or bytes. |
| `unavailable` / `3` | Unreadable input, missing receipt/block, HTTP/RPC failure (including HTTP 206 Partial Content), timeout or body limit. For `cat`, a byte count that differs from Kubo’s `X-Content-Length` triggers this result even with HTTP 200. If the endpoint omits the header, the verifier skips this comparison. |
| `partial` / `4` | Ledger and retrieval checks passed, but this non-raw CID has no independent expected digest; content integrity is unsupported. |

Reports include a fixed `reason`, `stage`, local UTC `observedAt`, validated public identifiers, `contentBytes` after retrieval, and per-check results. `block.number` and `block.timestamp` are decimal strings; timestamp is Unix seconds from RPC. Earlier successful checks remain visible on failure: corrupt bytes can be `available` while content is `mismatch`. Payloads, signatures, content digests, endpoints, credentials and raw errors are omitted.

**Trust boundary:** the RPC is trusted for chain/receipt/block observations; verify the Ledger implementation separately. These are snapshot checks, without finality or protection against later reorganizations. Availability does not prove long-term pinning or independently reachable peers.

Only operator-supplied endpoints are used. Use HTTPS for remote endpoints (HTTP is permitted on loopback). Set `rpcUrl` to the chain RPC and `ipfsUrl` to the Kubo base URL without `/api/v0`, a query or a fragment. Even a trailing `?` or `#` in `ipfsUrl` returns `invalid_settings` before any request.

Optional `rpcAuthorization` and `ipfsAuthorization` strings go only to their respective endpoint; store them in this private file, not shell arguments. Environment credentials are ignored, URL userinfo is rejected, and redirects are refused. Kubo `cat` may retrieve/cache blocks; verification never uploads, pins, signs, submits jobs, broadcasts, or calls worker routes.

Each input file is limited to 65,536 bytes and each response to 131,072 decoded bytes. Large otherwise-valid receipts/content report `unavailable` rather than being partially accepted. `requestTimeoutMs` defaults to 10,000 (maximum 30,000); `timeoutMs` bounds verification at 30,000 by default (maximum 120,000). Both are positive integers and cover streaming. At most four HTTP requests are made, with no polling or retries. Re-run explicitly for a new observation after inspecting a failure. Unknown record/settings keys are rejected before HTTP.

## Worker endpoints

Queue and report endpoints under `/v1/worker/*` require `Authorization: Bearer TOKEN` and return HTTP 200 on success. [Evidence reads](#mycelium-evidence-reads) use a separate credential and binary response. Claim takes `{target, execution}` matching the target's persisted identity and returns `{work, leaseMs}`, where `work` is null when unavailable. A work object includes the signed envelope, request ID, random lease UUID, deadline, and `{cid, transaction}` checkpoint. The worker verifies signatures and the allowlist again. Ledger transaction checkpoints contain `rawTransaction` and `transactionHash`. Only the authenticated worker and database can access raw transaction bytes.

Queue and report request bodies must be JSON objects. Claim also requires an `execution` object. Invalid shapes return HTTP 400 `invalid_worker_request` after worker authentication and before store access. Object-shaped execution identities that differ from the configured identity return 409 `execution_identity_mismatch`. Unexpected store failures return 503 `inbox_unavailable`.

Source workers send new and resumed unsigned CIDs to `/v1/worker/retain` with the checkpoint body. This requires the hosted store. If the route is missing, upgrade the host before retrying. Signed transactions still use the original checkpoint route.

The worker requires HTTP 200 with just `{"saved":true}` from both routes. It waits for `/retain` before signing or completing an IPFS-only job and for `/checkpoint` before broadcasting a newly signed transaction. Any other reply triggers a retry request.

Renew takes `{requestId, lease}`. Checkpoint takes `{requestId, lease, checkpoint}` where checkpoint contains only `cid` or only `transaction`. Completion takes `{requestId, lease, result}`. Retry takes `{requestId, lease}` and lets the database decide whether to retry, fail after ten pre-transaction attempts, or keep a transaction awaiting reconciliation. Stale/expired leases return 409. Worker tokens are privileged: a holder can read queued messages and report execution results. This is operator-controlled infrastructure, not proof of work by an untrusted executor.

### Mycelium evidence reads

`POST /v1/worker/evidence/api/v0/cat?arg=CID` accepts an empty body and one canonical lowercase base32 raw CIDv1 with a SHA-256 digest. Both hosts derive a queue-specific bearer credential from the existing worker secret in memory. Rotating that secret on both hosts rotates read access. The worker token is rejected on this route and the read credential cannot claim jobs or write reports.

The inbox constructs a fixed online Kubo block read without forwarding headers or extra parameters. Success returns HTTP 200 with up to 128 KiB of CID-verified bytes. Two reads can run concurrently with an eight-second deadline each. Bad credentials return 401, invalid CIDs or bodies 400, disabled routes 404, and busy or unavailable reads 503. Keep the credential private. It can retrieve any supported raw CID and consume bandwidth. Kubo may fetch and cache blocks from peers. The endpoint never requests pins.

See [host configuration](host-inbox.md#hosted-publication-store-source-builds) and [worker verification](peers/README.md#verify-the-mycelium-reader).

### Mycelium report writes

The report writer uses the existing worker bearer token, never a database password. `myceliumReportWrites` is an optional boolean in the **inbox** configuration and defaults to `false`. Only a Ledger target can enable it. The setting permits report coordination; it does not designate a sender, start a publisher, or authorize a restart after a restore. The ordinary daily observer continues to create local files only.

`POST /v1/worker/report` takes `{target, execution, day}`. Use the inbox’s stored `execution` identity: `{mode: "ledger", chainId, ledgerContract, nodeAddress}`. Send `chainId` as a JSON number and both addresses in lowercase. A quoted chain ID or mixed-case address returns HTTP 409 `execution_identity_mismatch`.

A null day discovers an outstanding or last-completed day without disclosing its transaction. A matching day returns its CID, saved transaction and completion flag. The reply includes `writesEnabled` and `claimRevision`, the target’s ordinary lease count as a decimal string. Without explicit write support a fresh writer stops before uploading.

Four authenticated POSTs under `/v1/worker/report/` carry the same `target`, `execution`, `day`, and `cid`:

| Endpoint | Additional field | Acknowledged result (also includes `target`, `day`, `cid`) |
| --- | --- | --- |
| `publish` | `content`: canonical base64 of the approved frozen bytes (at most 131,072 bytes before encoding) | `content`: base64 of the offline read after verifying the recursive pin. Compare it and the CID locally before reservation or signing. Only this route allows 180,224-byte JSON requests and replies. |
| `reserve` | `claimRevision` from the lookup before pricing, and `previous`: null for no prior report, otherwise the last completed `{day, transactionHash}` checked against the signer journal | `reserved`: boolean. `false` means the target is busy or another job acquired a lease. Duplicate reservations or a changed report history return 409. |
| `checkpoint` | `transaction`: the original `{rawTransaction, transactionHash}` | `saved`: the committed hash. Do not broadcast until it matches the independently saved signer hash. |
| `complete` | `result`: `{status, cid, transactionHash}`; a verified revert has `status: failed` and `error: transaction_reverted` | `completed`: the same hash, and `status`. A revert is not a published report. |

A report approval covers only the frozen day. The report session neither leases nor expires an inbox job. The writer checks the RPC chain ID, Ledger bytecode, gas limits and pending funds before reserving the target. Failed quotes leave ordinary jobs available. Under the target lock the inbox also refuses a quote if an ordinary job took a lease during pricing, even if that job already finished. After a reservation request, a lost reply or interrupted signature requires reconciliation. Never assume an approval is reusable.

A healthy worker with ready jobs but no leases may be waiting for a report. Queue inspection counts ordinary jobs only. With the worker credential, look up the report with `day: null`, then repeat the lookup with the returned day. `completed: false` blocks new leases even when `transaction` is null or report writes have since been disabled. Keep the signed bytes private. Do not remove that row to free the queue.

The inbox trusts its worker to verify the receipt; the acknowledgement is not independent Ledger evidence. An ambiguous reply is not a reason to repeat the reservation, change the transaction, or claim a job. A completion may already have released the database reservation. Stop the writer and check the original hash, block position and frozen bytes using the [report inspection command](peers/README.md#run-the-local-mycelium-day-check-on-a-designated-worker). Only exit 0 verifies publication. The specific failed-transaction diagnostic means the reader checked a failed receipt and the original hash at its block position. Other inspection errors do not establish that the transaction failed. If both stores may have been restored, reconcile with independently retained signing history before any new work.

## Inspect the queue without claiming work

An operator can inspect the complete queue's counts and its next blocking job without a client's signed job file. `POST /v1/worker/inspect` requires the existing worker bearer token, `Content-Type: application/json`, and exactly `{"target":"my-node"}`. A different target returns 409 `target_mismatch`; extra or missing fields return 400 `invalid_worker_request`. The response is not public. **The worker token still grants full worker authority; this endpoint does not make that credential read-only.** Keep it on operator-controlled machines and send it only to the approved inbox origin.

With production dependencies installed, run from the repository root:

```sh
node node/production/src/inbox/client.mjs inspect https://inbox.example.org my-node TOKEN_FILE
```

Replace the example origin, target and `TOKEN_FILE` with your installation's values. The protected token file contains only the existing worker token, optionally followed by a newline; do not supply an environment file or a signing key. The command never reads signing keys or sends the token in command-line arguments. HTTPS is required except on loopback; redirects are rejected. Exit 0 means a valid snapshot was retrieved, **not** that the worker is running or the queue is healthy. Invalid inputs, unavailable services and malformed responses exit 1 with a generic error. If inspection fails, check the inbox and proxy routes. Using `claim` would take work from the queue.

The bounded JSON response includes:

| Field | Interpretation |
| --- | --- |
| `target`, `observedAt` | Queue identity and database statement time, not a worker heartbeat. |
| `capacity.maxJobs`, `retainedJobs`, `availableJobs` | Configured capacity, all retained records, and nonnegative remaining slots. Terminal replay records occupy capacity until ordinary pruning. Reducing capacity below retained rows reports zero available slots. |
| `counts` | Stored counts for `queued`, `processing`, `published`, `logged`, `failed`, `expired`. These are database results, not independently verified chain/content evidence. |
| `queued.ready` | Queued records whose deadline has not passed; they can still be blocked by processing work. |
| `queued.expiredPendingSweep` | Queued records whose deadline has passed but the next worker claim has not yet marked them expired. Inspection does not expire them. |
| `queued.oldestCreatedAt` | Oldest unexpired queued record's creation time, or null. Compare with `observedAt` to assess waiting time. |
| `head` | The processing record, otherwise the oldest unexpired queued record (creation time then request ID), or null. Includes request ID, status, attempts, creation/update/expiry times, lease deadline and the indicators below. |
| `head.leaseState` | `active`: a lease ID and future deadline exist; `backoff`: a future deadline without a lease ID; `available`: no future deadline. Active does not prove a live worker; available does not authorize skipping this job. |
| `head.checkpoint` | `none`, `cid`, or `transaction`: the furthest saved execution stage. A transaction checkpoint does not establish broadcast, mining or success. |

The response excludes signed payloads, signatures, lease IDs, CIDs, transaction hashes/bytes, credentials and arbitrary error text. It is safe to repeat the read, but operational identifiers and timing can still be private. Use the existing signed-job status and Ledger evidence tools when more specific evidence is required.

All fields come from one SQL snapshot in a read-only transaction. The query scans retained rows with a two-second statement deadline and does not acquire the target's mutation lock. Each inbox process permits one inspection in flight; concurrent requests receive 503 `inspection_busy`. Other database failures return 503 `inbox_unavailable`. The client bounds the HTTP exchange at ten seconds and the response at 131,072 bytes, validates the response shape and makes no automatic retries. Avoid frequent polling on large queues; inspect again after a failure or a meaningful worker transition.

An inspection never claims, expires, prunes, retries or repairs work and does not contact IPFS or Ethereum. The view can become stale immediately. A processing transaction checkpoint continues to block later jobs even after its lease or original job deadline expires. Keep the original worker identity and checkpoint, and use the existing reconciliation procedure; never delete or replace a transaction to make the queue appear healthy.

## Transaction safety

Claims and mutations lock a PostgreSQL target row, and an index permits only one `processing` job per target. Retry delays retain that job at the head of the queue. A new lease cannot replace a saved CID or signed transaction. The worker publishes, saves the CID, prepares a transaction, commits its signed bytes, and only then broadcasts. A lost checkpoint acknowledgement causes no broadcast in that attempt. Recovery reads the committed checkpoint and reuses the same bytes and hash. A delayed worker can at most rebroadcast that same transaction; its stale lease cannot alter state.

The worker checks chain/contract configuration, verifies prepared transactions against its identity and fee/gas ceilings, and checks Ledger receipt events before success. A mined revert ends the job as failed. Timeout, malformed receipt, missing event, or unknown broadcast result preserves the transaction and blocks subsequent jobs. There is no automatic fresh nonce, fee bump, cancellation, or fail-open. Use a dedicated node account and do not concurrently send through another target or direct API. Lowering fee limits below a pending checkpoint can pause recovery; restore compatible limits before resuming.

PostgreSQL is the source of truth for retry protection. Keep durable commits and reliable storage enabled, and reconcile before restoring older backups. This protocol does not guarantee safety after loss or manual mutation of committed database state. A `logged` result is receipt verification at observation time, not a guarantee against future chain reorganizations. IPFS publication may repeat after a crash before its checkpoint; publishing the same canonical signed bytes is content-addressed and does not incur another Ledger transaction.

## Validation

From the repository root, run `npm --prefix node/production test` and `npm --prefix node/production run test:inbox`. The latter starts an isolated PostgreSQL container and tests durable offline acceptance, service/database restart, lease races, signature/authentication rejection, capacity, retention, and Ledger recovery with lost acknowledgements/receipts. Kernel transports in the fault tests are controlled fixtures, with real signing and receipt verification. Run `test:inbox:docker` for the packaged services against PostgreSQL, Kubo, and Anvil.
