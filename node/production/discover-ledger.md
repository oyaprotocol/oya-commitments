# Find Ledger records to verify

See [Find Ledger records to verify](inbox-api.md#find-ledger-records-to-verify) for the discovery command and verifier settings.

## Retain content from a range

From the repository root, create a private history directory on a filesystem that supports hard links. Pass the inclusive range, existing verifier settings and directory explicitly:

```sh
mkdir -m 700 history
node node/production/src/retain-range.mjs 1000 1099 evidence.json history
```

Discovery splits the range into consecutive queries of up to 1,024 blocks under one deadline. Retention starts only after the whole scan succeeds with at most 32 candidates in total. It verifies one candidate at a time. Each verification uses the configured deadlines and 128 KiB response limit. Only authenticated raw CID bytes are saved; the CID (content identifier) names the file. Keep the directory and its parents under your control.

Exit 0 means every candidate returned by this RPC was saved or already matched a local file. Exit 2 prints per-position outcomes including gaps. Restore the content source and rerun the same command: it checks current chain evidence and hashes existing copies without fetching them again. Inspect a conflicting file before moving it aside; retention never replaces it. Exit 1 means the scan or setup failed. Narrow an oversized range. For a single block with more than 32 returned records, select the records to keep as described below. A later scan may see different logs after a reorganization. A successful scan is not proof of full history.

## Retain selected records from one block

Run discovery for one block. From its JSON array, copy the entries you want into `selected.json`, keeping the surrounding `[` and `]`. Use 1–32 entries. Keep each `transactionHash` and `logIndex` together: the index is the event’s position in the entire block, not its position in your list. Keep settings and results in a trusted working directory outside Git. With `PRODUCTION` set to the absolute path of your checkout’s `node/production`, run:

```sh
node "$PRODUCTION/src/discover-ledger.mjs" 1050 1050 evidence.json
# After choosing entries, use the same block, settings and private history directory.
node "$PRODUCTION/src/retain-range.mjs" --records 1050 selected.json evidence.json history
```

`selectionComplete: true` (exit 0) means all **selected** records were saved or already matched local files. It says nothing about the rest of the block or whether the block is final. Each retry checks the receipt and its current block before fetching missing bytes. A record now in another block is reported as `outside_range` and its content is not fetched. Inspect per-record outcomes on exit 2. On exit 1, check the inputs, including duplicate indices and the 64 KiB list limit. Discovery and receipt reads still have the same 128 KiB response cap.
