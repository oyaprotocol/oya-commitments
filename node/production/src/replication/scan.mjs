import { discoveryReader, LogRangeLimit } from '../discover-ledger.mjs';
import { blockHash, blockQuantity, logPositions } from '../ledger-log-positions.mjs';

export class ScanPause extends Error {}

// A page spans up to 1,024 finalized blocks starting at the first unscanned block.
// Split ranges commit separately but share the page deadline.
export async function scanPage(config, cursor, observe, commit, signal) {
    const deadline = AbortSignal.timeout(config.timeoutMs);
    const stop = signal ? AbortSignal.any([signal, deadline]) : deadline;
    const { rpc, logsForRange } = discoveryReader(config, stop);
    const hashes = new Map();
    function remember(height, hash) {
        if (hashes.has(height) && hashes.get(height) !== hash) throw new ScanPause('hash_conflict');
        hashes.set(height, hash);
    }
    async function header(height) {
        const tag = height === undefined ? 'finalized' : `0x${height.toString(16)}`;
        const block = await rpc('eth_getBlockByNumber', [tag, false]);
        if (!block) throw new ScanPause(height === undefined ? 'finality_unavailable' : 'block_unavailable');
        const number = blockQuantity(block.number);
        if (height !== undefined && number !== height) throw new ScanPause('wrong_block');
        remember(number, blockHash(block.hash));
        return number;
    }

    let queries = 0;
    async function scan(from, to) {
        // Bound request amplification too. A later pass resumes at the first uncommitted height.
        if (++queries > 32) return;
        await header(to);
        let logs;
        try {
            logs = await logsForRange(from, to);
        } catch (error) {
            if (!(error instanceof LogRangeLimit) && error.reason !== 'body_limit') throw error;
            if (from === to) throw new ScanPause('block_limit');
            const middle = from + Math.floor((to - from) / 2);
            await scan(from, middle);
            await scan(middle + 1, to);
            return;
        }
        const positions = logPositions(logs, from, to, config.ledgerContract, { withBlockHash: true });
        for (const position of positions) remember(position.block, position.blockHash);
        await header(to);
        stop.throwIfAborted();
        commit(from, to, hashes.get(to), positions);
    }

    if (blockQuantity(await rpc('eth_chainId', [])) !== config.chainId) throw new ScanPause('wrong_chain');
    const head = await header();
    if (head === Number.MAX_SAFE_INTEGER) throw new ScanPause('unsafe_height');
    if (cursor.finalized !== null) {
        if (head < cursor.finalized) throw new ScanPause('finality_retreat');
        remember(cursor.finalized, cursor.finalizedHash);
        const lastCommitted = cursor.lastHash === null ? null : cursor.nextBlock - 1;
        if (head > cursor.finalized && cursor.finalized !== lastCommitted) await header(cursor.finalized);
        if (lastCommitted !== null) {
            remember(lastCommitted, cursor.lastHash);
            await header(lastCommitted);
        }
    }
    if (head !== cursor.finalized) {
        await header(head);
        stop.throwIfAborted();
        observe(head, hashes.get(head));
    }
    if (cursor.nextBlock <= head) await scan(cursor.nextBlock, Math.min(head, cursor.nextBlock + 1023));
}
