import { lstat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ChunkError, discoverLedger } from './discover-ledger.mjs';
import { checkSavedContent, evidenceKeys, ledgerEvidenceRecord, ledgerEvidenceSettings,
    readEvidenceJson, verifyLedgerSnapshot } from './ledger-evidence.mjs';
import { saveContent } from './verify-ledger.mjs';

const maxRecords = 32;

async function retain(record, settings, directory, from, to) {
    let local;
    const { report, content } = await verifyLedgerSnapshot(record, settings, {
        returnContent: true,
        async shouldFetchContent(cid, block) {
            if (block < from || block > to) local = 'outside_range';
            else {
                const check = await checkSavedContent(cid, directory);
                if (check.status === 'verified') local = 'already_saved';
                else if (check.status === 'mismatch') local = 'saved_conflict';
                else if (check.status === 'partial') local = check.reason;
            }
            return local === undefined;
        },
    });
    if (report.reason === 'content_not_requested') return local;
    if (report.status !== 'verified') return report.reason;
    try { await saveContent(directory, report.cid, content); }
    catch { return 'save_failed'; }
    return 'saved';
}

// Discovery positions in a single block have unique, block-global log indices.
function selectedPositions(input) {
    if (!Array.isArray(input) || !input.length || input.length > maxRecords) throw new Error('Invalid selection size');
    const indices = new Set();
    return input.map(position => {
        evidenceKeys(position, ['transactionHash', 'logIndex']);
        const record = ledgerEvidenceRecord(position);
        if (indices.has(record.logIndex)) throw new Error('Duplicate log position');
        indices.add(record.logIndex);
        return record;
    });
}

export async function retainRange(from, to, settings, directory, selection) {
    const path = resolve(directory);
    const entry = await lstat(path);
    if (!entry.isDirectory() || entry.uid !== process.getuid() || (entry.mode & 0o077)) {
        throw new Error('Choose an existing private directory');
    }
    const selected = selection !== undefined;
    let records;
    if (selected) {
        if (!Number.isSafeInteger(from) || from < 0 || from !== to) throw new Error('Select one block');
        ledgerEvidenceSettings(settings);
        records = selectedPositions(selection);
    } else records = await discoverLedger(from, to, settings, maxRecords);
    const results = [];
    for (const record of records) {
        results.push({ ...record, outcome: await retain(record, settings, path, from, to) });
    }
    const complete = results.every(r => ['saved', 'already_saved'].includes(r.outcome));
    return selected ? { block: from, selectionComplete: complete, results } : { from, to, complete, results };
}

function blockNumber(text) {
    if (!/^(0|[1-9][0-9]*)$/.test(text) || !Number.isSafeInteger(Number(text))) throw new Error('Invalid block number');
    return Number(text);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    const args = process.argv.slice(2);
    const selected = args[0] === '--records';
    try {
        const [first, second, settings, directory, ...extra] = selected ? args.slice(1) : args;
        if (!second || !directory || !settings || extra.length) throw new Error();
        const from = blockNumber(first), to = selected ? from : blockNumber(second);
        const report = await retainRange(from, to, await readEvidenceJson(settings), directory,
            selected ? await readEvidenceJson(second) : undefined);
        console.log(JSON.stringify(report, null, 2));
        if (!(report.selectionComplete ?? report.complete)) process.exitCode = 2;
    } catch (error) {
        if (error instanceof ChunkError) console.error(error.message);
        console.error(selected
            ? 'Retention failed. Pass --records BLOCK RECORDS_FILE SETTINGS DIRECTORY. Use 1–32 distinct log positions and an existing private directory.'
            : 'Retention failed. Pass FROM TO SETTINGS DIRECTORY. Check the private directory, settings and RPC, or narrow the range (32 records maximum).');
        process.exitCode = 1;
    }
}
