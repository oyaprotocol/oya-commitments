import { quantity, readRpc } from './operator-balance.mjs';

const hash = /^0x[0-9a-fA-F]{64}$/;
const address = /^0x[0-9a-fA-F]{40}$/;
const hexQuantity = /^0x(?:0|[1-9a-fA-F][0-9a-fA-F]{0,15})$/;

// Ethereum uses the same empty trie root for transaction and receipt lists.
const emptyRoot = '0x56e81f171bcc55a6ff8345e692c0f86e5b48e01b996cadc001622fb5e363b421';

function wrappedHex(hex) {
    return `<code>${hex.match(/.{1,12}/g).join('<wbr>')}</code>`;
}

function checked(value, pattern) {
    if (typeof value !== 'string' || !pattern.test(value)) throw new Error('Invalid block data.');
    return value.toLowerCase();
}

function transactionRows(receipts, hashes, blockHash, height, ledger) {
    if (!Array.isArray(receipts) || receipts.length !== hashes.length) throw new Error('Incomplete receipts.');
    const rows = new Array(hashes.length);
    for (const receipt of receipts) {
        const index = BigInt(checked(receipt.transactionIndex, hexQuantity));
        const id = checked(receipt.transactionHash, hash);
        if (checked(receipt.blockHash, hash) !== blockHash || checked(receipt.blockNumber, hexQuantity) !== height ||
            hashes[index] !== id || rows[index] !== undefined) throw new Error('Receipt does not match block.');
        const to = receipt.to === null ? null : checked(receipt.to, address);
        const sender = checked(receipt.from, address);
        if (receipt.status !== '0x0' && receipt.status !== '0x1') throw new Error('Unknown receipt outcome.');
        rows[index] = to !== ledger ? '' : `<tr><td>${index}</td><td>${receipt.status === '0x1' ? 'Succeeded' : 'Failed'}</td>` +
            `<td>${wrappedHex(id)}</td><td>${wrappedHex(sender)}</td></tr>`;
    }
    return rows.filter(Boolean);
}

async function inspect({ viewRpc, chainId, ledgerContract }, tag) {
    if (!viewRpc) return [503, '<p>No usable read endpoint. Check the node and operator profile settings.</p>'];
    const signal = AbortSignal.timeout(5000);
    let heading = '';
    try {
        if (await quantity(viewRpc, signal, 1, 'eth_chainId', []) !== BigInt(chainId)) {
            return [503, '<p>Wrong chain. No block requested.</p>'];
        }
        const block = await readRpc(viewRpc, signal, 2, 'eth_getBlockByNumber', [tag, false]);
        if (block === null) return [404, '<p>The read endpoint has no block for this selection.</p>'];
        const blockHash = checked(block.hash, hash), height = checked(block.number, hexQuantity);
        if ((tag !== 'latest' && tag !== height) || !Array.isArray(block.transactions)) throw new Error();
        const hashes = block.transactions.map(id => checked(id, hash));
        if (new Set(hashes).size !== hashes.length || [block.transactionsRoot, block.receiptsRoot].some(
            root => (checked(root, hash) === emptyRoot) !== (hashes.length === 0))) throw new Error();
        heading = `<h2>Block ${BigInt(height)}</h2><p>${wrappedHex(blockHash)}</p>`;
        const receipts = hashes.length ? await readRpc(viewRpc, signal, 3, 'eth_getBlockReceipts', [blockHash]) : [];
        const rows = transactionRows(receipts, hashes, blockHash, height, ledgerContract.toLowerCase());
        const result = rows.length ? `<p>${rows.length} direct of ${hashes.length} transactions.</p>` +
            `<table><thead><tr><th>Index</th><th>Outcome</th><th>Transaction hash</th><th>From</th></tr></thead><tbody>${rows.join('')}</tbody></table>`
            : `<p>No direct Ledger transactions in this block. Transactions checked: ${hashes.length}.</p>`;
        return [200, heading + result];
    } catch {
        return [503, heading + (signal.aborted ? '<p>Read timed out. Transactions unknown.</p>' :
            '<p>Transactions unknown. Check the endpoint, block receipt support and reply size, then retry.</p>')];
    }
}

export function createBlockView(profile) {
    let currentTag, pending;
    return async function blockView(url) {
        const selection = /^\/transactions\?block=(0|[1-9][0-9]{0,15})?$/.exec(url);
        const form = `<form action="/transactions" method="get"><label>Block number (blank for latest) ` +
            `<input name="block" inputmode="numeric" pattern="0|[1-9][0-9]{0,15}" maxlength="16" value="${selection?.[1] ?? ''}"></label> <button>Inspect block</button></form>`;
        let status = 200, result = '';
        if (profile.mode === 'ipfs') result = '<p>Not applicable: this node uses IPFS only.</p>';
        else if (selection) {
            const tag = selection[1] === undefined ? 'latest' : `0x${BigInt(selection[1]).toString(16)}`;
            if (!pending) {
                currentTag = tag;
                pending = inspect(profile, tag).finally(() => { pending = undefined; });
            }
            [status, result] = currentTag === tag ? await pending : [429, '<p>Another block is being read. Try again shortly.</p>'];
        } else if (url !== '/transactions') {
            status = 400;
            result = '<p>Enter a nonnegative decimal block number of up to 16 digits, or leave it blank.</p>';
        }
        return [status, `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Direct Ledger transactions</title>
<meta name="viewport" content="width=device-width, initial-scale=1"></head><body><main><a href="/">Local node health</a>
<h1>Direct Ledger transactions</h1><p>Transactions sent to the Ledger itself. Calls forwarded by another contract are not listed.</p>
${profile.mode === 'ledger' ? `<p>Chain ${profile.chainId} · Ledger ${wrappedHex(profile.ledgerContract)}</p>${form}` : ''}
${result}</main></body></html>`];
    };
}
