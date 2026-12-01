// keccak256('Log(address,bytes32,string)')
export const topic = '0xce2d845fcf02211a951a2153c1ddf64ec48ef6d54644ea188101f10018b871dc';

export function blockQuantity(value) {
    if (typeof value !== 'string' || !/^0x(?:0|[1-9a-f][0-9a-f]{0,15})$/i.test(value)) throw new Error('Invalid quantity');
    const n = Number(BigInt(value));
    if (!Number.isSafeInteger(n)) throw new Error('Unsafe quantity');
    return n;
}

export function logPositions(logs, from, to, ledger) {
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
        return { block, transactionHash: log.transactionHash.toLowerCase(), logIndex };
    }).sort((a, b) => a.block - b.block || a.logIndex - b.logIndex);
}
