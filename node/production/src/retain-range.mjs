import { isMain } from './is-main.mjs';
import { lstat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { ChunkError, discoverLedger } from './discover-ledger.mjs';
import { readEvidenceJson, readSavedSnapshot, verifyLedgerSnapshot } from './ledger-evidence.mjs';
import { saveContent } from './verify-ledger.mjs';

async function retain(record, settings, directory, from, to, discovered) {
    let local;
    const { report, content } = await verifyLedgerSnapshot(record, settings, {
        returnContent: true,
        async shouldFetchContent(cid, block, { ledgerLogs }) {
            if (block < from || block > to) local = 'outside_range';
            else if (ledgerLogs.length !== discovered.size || ledgerLogs.some(log => log.removed || !discovered.has(log.logIndex))) {
                local = 'discovery_conflict';
            } else {
                const { report: check, missing } = await readSavedSnapshot(cid, directory);
                if (check.status === 'verified') local = 'already_saved';
                else if (check.status === 'mismatch') local = 'saved_conflict';
                else if (!missing) local = check.reason;
            }
            return local === undefined;
        },
    });
    const result = { ...record, outcome: report.reason === 'content_not_requested' ? local : report.reason };
    if (report.checks.ledger === 'verified' && local !== 'outside_range') result.cid = report.cid;
    if (report.status === 'verified') {
        try {
            await saveContent(directory, report.cid, content);
            result.outcome = 'saved';
        } catch { result.outcome = 'save_failed'; }
    }
    return result;
}

export async function retainRange(from, to, settings, directory) {
    const path = resolve(directory);
    const entry = await lstat(path);
    if (!entry.isDirectory() || entry.uid !== process.getuid() || (entry.mode & 0o077)) {
        throw new Error('Choose an existing private directory');
    }
    const records = await discoverLedger(from, to, settings, from === to ? Infinity : 32);
    const byTransaction = new Map();
    for (const { transactionHash, logIndex } of records) {
        if (!byTransaction.has(transactionHash)) byTransaction.set(transactionHash, new Set());
        byTransaction.get(transactionHash).add(BigInt(logIndex));
    }
    const results = [];
    for (const record of records) {
        results.push(await retain(record, settings, path, from, to, byTransaction.get(record.transactionHash)));
    }
    return { from, to, complete: results.every(r => ['saved', 'already_saved'].includes(r.outcome)), results };
}

if (await isMain(import.meta)) {
    try {
        const [from, to, settings, directory, ...extra] = process.argv.slice(2);
        if (!directory || !settings || extra.length || ![from, to].every(v => /^(0|[1-9][0-9]*)$/.test(v))) throw new Error();
        const report = await retainRange(Number(from), Number(to), await readEvidenceJson(settings), directory);
        console.log(JSON.stringify(report, null, 2));
        if (!report.complete) process.exitCode = 2;
    } catch (error) {
        if (error instanceof ChunkError) console.error(error.message);
        console.error('Retention failed. Pass FROM TO SETTINGS DIRECTORY. Check the private directory, settings and RPC, and response size. Multi-block ranges allow at most 32 records.');
        process.exitCode = 1;
    }
}
