# Find Ledger records to verify

See [Find Ledger records to verify](inbox-api.md#find-ledger-records-to-verify) for the discovery command and verifier settings.

## Retain content from a range

From the repository root, create a private history directory on a filesystem that supports hard links. Pass the inclusive range, existing verifier settings and directory explicitly:

```sh
mkdir -m 700 history
node node/production/src/retain-range.mjs 1000 1099 evidence.json history
```

Discovery splits the range into consecutive queries of up to 1,024 blocks under one deadline. Retention starts only after the whole scan succeeds. It verifies one candidate at a time. Each verification uses the configured deadlines and 128 KiB response limit. Only authenticated raw CID bytes are saved; the CID (content identifier) names the file. Keep the directory and its parents under your control.

Exit 0 means every candidate returned by this RPC was saved or already matched a local file. Exit 2 prints per-position outcomes including gaps. Once the receipt and its block confirm a log in the requested range, its row includes `cid`, the expected filename in the history directory. Check `outcome` before treating a CID as a saved copy.

`discovery_conflict` means the Ledger log positions returned for this transaction disagree with its receipt. The command skips the file check and download for that row. Keep the report, check the transaction with a trusted chain source and rerun the same range. If discovery omits a whole transaction, there is no receipt to compare.

`saved_conflict` means the local bytes differ. `saved_unreadable` means retention could not safely check the entry, for example because it was a symlink or exceeded 128 KiB. Neither outcome requests content from Kubo. Inspect the entry and permissions before moving a file aside or retrying.

To check a backup later, keep the report separately from the archive. After restoring, pass a CID from a `saved` or `already_saved` row to `node node/production/src/verify-ledger.mjs --check-saved CID DIRECTORY`. This compares the restored bytes with that identifier offline. It checks that file, not the completeness of the chain history.

Restore the content source and rerun the same range to retry gaps. Retention rechecks current chain evidence, hashes existing copies without fetching them again, and never replaces a conflict. Exit 1 means the scan or setup failed. Multi-block ranges allow at most 32 candidates in total. To retain a busy block, pass its number as both endpoints, for example `1050 1050`. There is no record-count limit for a single block, but its discovery response must still fit in 128 KiB. More records mean more verification time and potentially more disk space. A later scan may see different logs after a reorganization. A successful scan is not proof of full history.

## Restore one signed message to Kubo

If Kubo loses a published message, restore it from the archive under its original CID. You don’t need another job or Ledger transaction. Rerunning retention alone won’t do this: `already_saved` checks the file, not a Kubo pin.

Use this procedure for confirmed loss after installation. If an initial publication check fails, stop and report it instead. Get approval to serve the message publicly. An online daemon can advertise the CID and your peer addresses even when you use `--offline` for local checks.

On the worker host, load the [worker’s Compose settings](run-locally.md#3-host-and-connect-the-inbox) and confirm the intended `ipfs` service is running. From the source checkout root with [production dependencies installed](README.md#install-and-validate), set these Bash variables:

- `CID`: the raw CID from the trusted Ledger record.
- `EXPECTED_AUTHOR`: the signing client’s address from an independent source. This can differ from the node that logged the CID.
- `ARCHIVE`: the absolute path to your private history directory. Keep the directory and file unchanged throughout the restore.

First compare the worker’s local bytes with the verified archive. Kubo can return damaged bytes with exit 0, even for a recursively pinned block.

```bash
(
  set -uo pipefail
  kubo() { docker compose exec -T ipfs ipfs --offline "$@"; }
  node node/production/src/verify-ledger.mjs --check-message "$CID" "$EXPECTED_AUTHOR" "$ARCHIVE" >/dev/null || {
    echo 'Archive verification failed. Check the CID, file and author.' >&2
    exit 1
  }
  kubo block get "$CID" | cmp -s "$ARCHIVE/$CID" - || {
    echo 'Local check failed. Import only if Kubo reported this exact CID missing above. Otherwise stop and investigate a possible byte mismatch or read error.' >&2
    exit 1
  }
  kubo pin ls --type=recursive "$CID"
) </dev/null
```

- Exit 0 and the exact CID followed by `recursive` confirm the local copy. Skip the import.
- If `pin ls` reports `is not pinned`, the bytes matched. Run `docker compose exec -T ipfs ipfs --offline pin add "$CID"`, then repeat the check above.
- Import the missing block below only if `block get` reports `block was not found locally (offline)` followed by `ipld: could not find` and the exact CID.
- For any other failure, including a byte mismatch, stop and investigate. Preserve the archive and the worker volume.

```bash
(
  set -uo pipefail
  kubo() { docker compose exec -T ipfs ipfs --offline "$@"; }
  file="$ARCHIVE/$CID"
  node node/production/src/verify-ledger.mjs --check-message "$CID" "$EXPECTED_AUTHOR" "$ARCHIVE" >/dev/null || {
    echo 'Archive verification failed. Check the CID, file and author.' >&2
    exit 1
  }
  restored=$(kubo block put --cid-codec=raw --mhtype=sha2-256 < "$file") || exit 1
  [ "$restored" = "$CID" ] || { echo 'Unexpected CID. Stopping before pinning.' >&2; exit 1; }
  kubo pin add "$CID" || exit 1
  kubo block get "$CID" | cmp "$file" - || exit 1
  kubo pin ls --type=recursive "$CID"
) </dev/null
```

Require exit 0 and the exact CID followed by `recursive`. This confirms a local pin and a byte-for-byte offline read. In source builds, the worker’s Kubo stays offline. Restoring its copy doesn’t repopulate the inbox’s hosted publication store or make the worker reachable. [Check the hosted pin](host-inbox.md#check-a-hosted-copy-source-builds) on the inbox host, then test public access from a separate peer.

On failure, preserve the archive and check the [message verification result](inbox-api.md#verify-the-author-of-a-saved-message) and local pin before retrying. The pin may already have succeeded.
