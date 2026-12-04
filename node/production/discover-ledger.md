# Find Ledger records to verify

See [Find Ledger records to verify](inbox-api.md#find-ledger-records-to-verify) for the discovery command and verifier settings.

## Retain content from a range

From the repository root, create a private history directory on a filesystem that supports hard links. Pass the inclusive range, existing verifier settings and directory explicitly:

```sh
mkdir -m 700 history
node node/production/src/retain-range.mjs 1000 1099 evidence.json history
```

Discovery splits the range into consecutive queries of up to 1,024 blocks under one deadline. Retention starts only after the whole scan succeeds. It verifies one candidate at a time. Each verification uses the configured deadlines and 128 KiB response limit. Only authenticated raw CID bytes are saved; the CID (content identifier) names the file. Keep the directory and its parents under your control.

Exit 0 means every candidate returned by this RPC was saved or already matched a local file. Exit 2 prints per-position outcomes including gaps. Restore the content source and rerun the same command: it checks current chain evidence and hashes existing copies without fetching them again. Inspect a conflicting file before moving it aside; retention never replaces it. Exit 1 means the scan or setup failed. Multi-block ranges allow at most 32 candidates in total. To retain a busy block, pass its number as both endpoints, for example `1050 1050`. There is no record-count limit for a single block, but its discovery response must still fit in 128 KiB. More records mean more verification time and potentially more disk space. A later scan may see different logs after a reorganization. A successful scan is not proof of full history.
