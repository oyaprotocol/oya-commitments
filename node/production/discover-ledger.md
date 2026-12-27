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

`saved_conflict` means the local bytes differ. `saved_unreadable` means retention could not safely check the entry, for example because it was a symlink or exceeded 128 KiB. Neither outcome requests content from Kubo. Inspect the entry and permissions before moving a file aside or retrying.

To check a backup later, keep the report separately from the archive. After restoring, pass a CID from a `saved` or `already_saved` row to `node node/production/src/verify-ledger.mjs --check-saved CID DIRECTORY`. This compares the restored bytes with that identifier offline. It checks that file, not the completeness of the chain history.

Restore the content source and rerun the same range to retry gaps. Retention rechecks current chain evidence, hashes existing copies without fetching them again, and never replaces a conflict. Exit 1 means the scan or setup failed. Multi-block ranges allow at most 32 candidates in total. To retain a busy block, pass its number as both endpoints, for example `1050 1050`. There is no record-count limit for a single block, but its discovery response must still fit in 128 KiB. More records mean more verification time and potentially more disk space. A later scan may see different logs after a reorganization. A successful scan is not proof of full history.
