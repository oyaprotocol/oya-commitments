// keccak256('Log(address,bytes32,string)')
export const topic = '0xce2d845fcf02211a951a2153c1ddf64ec48ef6d54644ea188101f10018b871dc';

export function blockQuantity(value) {
    if (typeof value !== 'string' || !/^0x(?:0|[1-9a-f][0-9a-f]{0,15})$/i.test(value)) throw new Error('Invalid quantity');
    const n = Number(BigInt(value));
    if (!Number.isSafeInteger(n)) throw new Error('Unsafe quantity');
    return n;
}

export function blockHash(value) {
    if (typeof value !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(value)) throw new Error('Invalid block hash');
    return value.toLowerCase();
}

export function logPositions(logs, from, to, ledger, { withBlockHash = false } = {}) {
    if (!Array.isArray(logs)) throw new Error('Expected logs');
    const positions = new Set();
    return logs.map(log => {
        const block = blockQuantity(log.blockNumber), logIndex = blockQuantity(log.logIndex);
        const key = `${block}:${logIndex}`;
        if (block < from || block > to || positions.has(key) || log.address?.toLowerCase() !== ledger.toLowerCase() ||
            !Array.isArray(log.topics) || log.topics[0]?.toLowerCase() !== topic ||
            (log.removed !== undefined && log.removed !== false) || typeof log.transactionHash !== 'string' ||
            !/^0x[0-9a-f]{64}$/i.test(log.transactionHash)) throw new Error('Inconsistent log response');
        positions.add(key);
        const position = { block, transactionHash: log.transactionHash.toLowerCase(), logIndex };
        if (withBlockHash) position.blockHash = blockHash(log.blockHash);
        return position;
    }).sort((a, b) => a.block - b.block || a.logIndex - b.logIndex);
}

// Blockscout API v2 address logs: the first page is newest first (block, log index).
// Pin the public explorer by chain; never derive this origin from an operator RPC URL.
const indexOrigins = new Map([[1, 'https://eth.blockscout.com'], [11155111, 'https://eth-sepolia.blockscout.com']]);
const maxIndexBytes = 512 * 1024;

export async function latestIndexedLedgerEvents({ chainId, ledgerContract }, fetchPage = fetch) {
    const origin = indexOrigins.get(chainId);
    if (!origin || typeof ledgerContract !== 'string' || !/^0x[0-9a-f]{40}$/i.test(ledgerContract)) {
        return { status: 'unavailable', positions: [] };
    }
    const ledger = ledgerContract.toLowerCase();
    const url = `${origin}/api/v2/addresses/${ledger}/logs?topic=${topic}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
        const res = await fetchPage(url, { method: 'GET', credentials: 'omit', redirect: 'error',
            headers: { accept: 'application/json' }, signal: controller.signal });
        if (res.status !== 200 || Number(res.headers.get('content-length')) > maxIndexBytes) throw new Error();
        const chunks = [];
        let bytes = 0;
        for await (const chunk of res.body) {
            bytes += chunk.length;
            if (bytes > maxIndexBytes) throw new Error();
            chunks.push(chunk);
        }
        const { items, next_page_params: cursor } = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
        if (!Array.isArray(items) || items.length > 50 ||
            (cursor !== null && (!cursor || typeof cursor !== 'object' || Array.isArray(cursor)))) throw new Error();
        const positions = [];
        let previous;
        for (const row of items) {
            const { block_number: block, index: logIndex, transaction_hash: hash } = row;
            const topics = row.topics;
            if (!Number.isSafeInteger(block) || block < 0 || !Number.isSafeInteger(logIndex) || logIndex < 0 ||
                (previous && (block > previous.block || (block === previous.block && logIndex >= previous.logIndex))) ||
                row.address?.hash?.toLowerCase() !== ledger || !Array.isArray(topics) || topics.length > 4 ||
                (row.removed !== undefined && row.removed !== false) || typeof hash !== 'string' || !/^0x[0-9a-f]{64}$/i.test(hash)) throw new Error();
            // Blockscout matches any topic slot. Nulls pad unused trailing slots.
            const firstNull = topics.indexOf(null);
            const used = firstNull < 0 ? topics : topics.slice(0, firstNull);
            if ((firstNull >= 0 && topics.slice(firstNull).some(value => value !== null)) ||
                !used.every(value => typeof value === 'string' && /^0x[0-9a-f]{64}$/i.test(value)) ||
                !used.some(value => value.toLowerCase() === topic)) throw new Error();
            previous = { block, logIndex };
            if (used[0].toLowerCase() === topic && positions.length < 32) {
                positions.push({ block, logIndex, transactionHash: hash.toLowerCase() });
            }
        }
        return { status: positions.length < 32 && cursor !== null ? 'partial' : 'observed',
            positions };
    } catch { return { status: 'unavailable', positions: [] }; }
    finally { clearTimeout(timer); controller.abort(); }
}
