import { isAbsolute, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { decodeLedgerEvent, hashLedgerCid } from '@oyaprotocol/ethereum';
import { blockQuantity, logPositions, topic } from './ledger-log-positions.mjs';
import { evidenceJson, ledgerEvidenceSettings, readEvidenceBytes, readEvidenceJson } from './ledger-evidence.mjs';

const hex = n => `0x${n.toString(16)}`;
export async function discoverLedger(from, to, input, maxRecords = Infinity, cid) {
    if (![from, to].every(n => Number.isSafeInteger(n) && n >= 0) || to < from) {
        throw new Error('Choose an inclusive range of mined blocks');
    }
    const topics = cid === undefined ? [topic] : [topic, null, hashLedgerCid(cid)];
    const config = ledgerEvidenceSettings(input);
    const signal = AbortSignal.timeout(config.timeoutMs);
    let seq = 0;
    async function rpc(method, params) {
        const request = { jsonrpc: '2.0', id: ++seq, method, params };
        const reply = evidenceJson(await readEvidenceBytes(config.rpc, '', request, signal, config.requestTimeoutMs));
        if (reply?.jsonrpc !== '2.0' || reply.id !== seq || !Object.hasOwn(reply, 'result') || Object.hasOwn(reply, 'error')) throw new Error('Invalid RPC response');
        return reply.result;
    }
    if (blockQuantity(await rpc('eth_chainId', [])) !== config.chainId) throw new Error('Wrong chain');
    if (blockQuantity(await rpc('eth_blockNumber', [])) < to) throw new Error('Range beyond head');
    const records = [];
    for (let start = from; start <= to; start += 1024) {
        const end = Math.min(to, start + 1023);
        let batch;
        try {
            const logs = await rpc('eth_getLogs', [{ fromBlock: hex(start), toBlock: hex(end), address: config.ledgerContract, topics }]);
            if (cid !== undefined && logs.some(log => decodeLedgerEvent(log, config.ledgerContract)?.cid !== cid)) {
                throw new Error('Unexpected CID in Ledger response');
            }
            batch = logPositions(logs, start, end, config.ledgerContract)
                .map(({ transactionHash, logIndex }) => cid === undefined ? { transactionHash, logIndex } : { transactionHash, logIndex, cid });
            signal.throwIfAborted();
        } catch {
            throw new ChunkError(`Discovery failed for blocks ${start}-${end}`);
        }
        if (records.length + batch.length > maxRecords) throw new Error('Too many records');
        records.push(...batch);
    }
    return records;
}

export class ChunkError extends Error {}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    const args = process.argv.slice(2);
    const byCid = args[0] === '--cid';
    const cid = byCid ? args[1] : undefined;
    const [from, to, override, ...extra] = byCid ? args.slice(2) : args;
    try {
        const settings = override ?? process.env.OYA_LEDGER_EVIDENCE_SETTINGS;
        if (override === undefined && !isAbsolute(settings ?? '')) throw new Error();
        if (extra.length || !settings || ![from, to].every(v => /^(0|[1-9][0-9]*)$/.test(v))) throw new Error();
        console.log(JSON.stringify(await discoverLedger(Number(from), Number(to), await readEvidenceJson(settings), Infinity, cid), null, 2));
    } catch (error) {
        if (error instanceof ChunkError) console.error(error.message);
        console.error('Discovery failed. Pass [--cid CID] FROM TO SETTINGS or set OYA_LEDGER_EVIDENCE_SETTINGS to an absolute settings path. Check the range and RPC availability. Retry a smaller range if needed.');
        process.exitCode = 1;
    }
}
