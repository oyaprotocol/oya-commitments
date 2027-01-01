import { isMain } from './is-main.mjs';
import { isAbsolute } from 'node:path';
import { decodeLedgerEvent, hashLedgerCid } from '@oyaprotocol/ethereum';
import { blockQuantity, logPositions, topic } from './ledger-log-positions.mjs';
import { evidenceJson, ledgerEvidenceSettings, readEvidenceBytes, readEvidenceJson } from './ledger-evidence.mjs';

class CidDiagnostic extends Error {}

const hex = n => `0x${n.toString(16)}`;

export class LogRangeLimit extends Error {}

function rangeLimit(error) {
    if (!Number.isInteger(error?.code) || typeof error.message !== 'string') return false;
    const message = error.message.slice(0, 512);
    if (/rate[- ]?limit|request rate exceeded|too many requests|per second|quota|requests per|credits/i.test(message)) return false;
    return error.code === -32005 || /block range|too many (logs|results)|response size|result limit/i.test(message) ||
        /more than [\d,]+ (logs|results)|limit.{0,30}blocks|exceeds.{0,30}(logs|results)/i.test(message);
}

export function discoveryReader(config, signal) {
    let seq = 0;
    async function rpc(method, params) {
        const request = { jsonrpc: '2.0', id: ++seq, method, params };
        // Some providers return a JSON-RPC range error with HTTP 400. Read that bounded
        // error for splitting, but only HTTP 200 may supply data for a checkpoint.
        let status;
        async function fetchImpl(url, options) {
            const response = await fetch(url, options);
            status = response.status;
            if (method === 'eth_getLogs' && status === 400) {
                return new Response(response.body, { headers: response.headers });
            }
            return response;
        }
        let bytes;
        try {
            bytes = await readEvidenceBytes(config.rpc, '', request, signal, config.requestTimeoutMs, { fetchImpl });
        } catch (error) {
            // An oversized HTTP 200 reply suggests too many logs. An oversized error page does not.
            if (method === 'eth_getLogs' && status === 200 && error.reason === 'body_limit') throw new LogRangeLimit();
            throw error;
        }
        const reply = evidenceJson(bytes);
        if (reply?.jsonrpc !== '2.0' || reply.id !== request.id) throw new Error('Invalid RPC response');
        if (method === 'eth_getLogs' && (status === 200 || status === 400) &&
            !Object.hasOwn(reply, 'result') && rangeLimit(reply.error)) throw new LogRangeLimit();
        if (status !== 200 || !Object.hasOwn(reply, 'result') || Object.hasOwn(reply, 'error')) throw new Error('Invalid RPC response');
        return reply.result;
    }
    function logsForRange(start, end, topics = [topic]) {
        return rpc('eth_getLogs', [{ fromBlock: hex(start), toBlock: hex(end), address: config.ledgerContract, topics }]);
    }
    return { rpc, logsForRange };
}

export async function discoverLedger(from, to, input, maxRecords = Infinity, cid) {
    if (![from, to].every(n => Number.isSafeInteger(n) && n >= 0) || to < from) {
        throw new Error('Choose an inclusive range of mined blocks');
    }
    const topics = [topic];
    if (cid !== undefined) {
        try {
            topics.push(null, hashLedgerCid(cid));
        } catch {
            throw new CidDiagnostic('Pass a lowercase Base32 CIDv1 with a SHA-256 digest to --cid.');
        }
    }
    const config = ledgerEvidenceSettings(input);
    const signal = AbortSignal.timeout(config.timeoutMs);
    const { rpc, logsForRange } = discoveryReader(config, signal);
    if (blockQuantity(await rpc('eth_chainId', [])) !== config.chainId) throw new Error('Wrong chain');
    if (blockQuantity(await rpc('eth_blockNumber', [])) < to) throw new Error('Range beyond head');
    const records = [];
    const transactionBlocks = new Map();
    for (let start = from; start <= to; start += 1024) {
        const end = Math.min(to, start + 1023);
        let batch;
        try {
            const logs = await logsForRange(start, end, topics);
            if (cid !== undefined && Array.isArray(logs)) {
                for (const log of logs) {
                    let decoded;
                    try { decoded = decodeLedgerEvent(log, config.ledgerContract); } catch { /* unverifiable event */ }
                    if (decoded?.cid !== cid) throw new CidDiagnostic(`Cannot verify returned Ledger event against the requested CID for blocks ${start}-${end}. Check the RPC provider.`);
                }
            }
            batch = logPositions(logs, start, end, config.ledgerContract);
            signal.throwIfAborted();
        } catch (error) {
            if (error instanceof CidDiagnostic) throw error;
            throw new ChunkError(`Discovery failed for blocks ${start}-${end}`);
        }
        if (records.length + batch.length > maxRecords) throw new Error('Too many records');
        for (const { block, transactionHash, logIndex } of batch) {
            // One transaction can emit several logs, but they must all belong to one block.
            const previous = transactionBlocks.get(transactionHash);
            if (previous !== undefined && previous !== block) {
                throw new ChunkError(`RPC returned the same transaction in blocks ${previous} and ${block}. Retry the full range. If the conflict persists, check the provider.`);
            }
            transactionBlocks.set(transactionHash, block);
            records.push(cid === undefined ? { transactionHash, logIndex } : { transactionHash, logIndex, cid });
        }
    }
    return records;
}

export class ChunkError extends Error {}

if (await isMain(import.meta)) {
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
        if (error instanceof ChunkError || error instanceof CidDiagnostic) console.error(error.message);
        if (!(error instanceof CidDiagnostic)) console.error('Discovery failed. Pass [--cid CID] FROM TO SETTINGS or set OYA_LEDGER_EVIDENCE_SETTINGS to an absolute settings path. Check the range and RPC availability. For size limits, retry a smaller range.');
        process.exitCode = 1;
    }
}
