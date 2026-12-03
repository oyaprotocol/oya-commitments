const chains = new Map([
    [1, ['Ethereum', 'eth.blockscout.com', 'etherscan.io']],
    [11155111, ['Sepolia', 'eth-sepolia.blockscout.com', 'sepolia.etherscan.io']],
]);
const limit = 10;
const maxBytes = 1024 * 1024;

async function lookup(host, ledger, fetchPage) {
    const response = await fetchPage(`https://${host}/api/v2/addresses/${ledger}/transactions?filter=to`, {
        signal: AbortSignal.timeout(5000), redirect: 'error', credentials: 'omit', headers: { accept: 'application/json' },
    });
    if (!response.ok || Number(response.headers.get('content-length')) > maxBytes) {
        await response.body?.cancel();
        throw new Error('History unavailable');
    }
    let size = 0;
    const chunks = [];
    for await (const chunk of response.body) {
        size += chunk.length;
        if (size > maxBytes) throw new Error('Page too large');
        chunks.push(chunk);
    }
    const { items } = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size)));
    if (!Array.isArray(items) || items.length > 50) throw new Error('Invalid page');
    const hashes = new Set();
    for (const item of items) {
        // The incoming index also returns the transaction that created this Ledger.
        if (item.to === null && item.created_contract?.hash?.toLowerCase() === ledger) continue;
        if (item.to?.hash?.toLowerCase() !== ledger || typeof item.hash !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(item.hash)) {
            throw new Error('Unexpected transaction');
        }
        const hash = item.hash.toLowerCase();
        if (hashes.has(hash)) throw new Error('Duplicate transaction');
        hashes.add(hash);
    }
    return [...hashes].slice(0, limit);
}

export function createHistoryView({ mode, chainId, ledgerContract }, fetchPage = fetch) {
    let pending;
    return async function historyView(submitted) {
        const chain = chains.get(chainId);
        let status = 200, content;
        if (mode === 'ipfs') content = '<p>Not applicable: this node uses IPFS only.</p>';
        else if (!chain) content = '<p>History is available on Ethereum and Sepolia only.</p>';
        else {
            const [name, host, explorer] = chain;
            const ledger = ledgerContract.toLowerCase(); // Validated by loadProfile.
            content = `<p>Load up to ${limit} recent direct transactions to Ledger <code>${ledger}</code> on ${name}. ` +
                `Loading sends this public Ledger address to ${host}. Select a transaction to see its details on Etherscan.</p>` +
                '<form action="/transactions" method="post"><button>Load incoming transactions</button></form>';
            if (submitted) {
                try {
                    pending ??= lookup(host, ledger, fetchPage).finally(() => { pending = undefined; });
                    const hashes = await pending;
                    content += hashes.length ? `<ol>${hashes.map(hash => `<li><a rel="noreferrer" href="https://${explorer}/tx/${hash}"><code>${hash.match(/.{1,12}/g).join('<wbr>')}</code></a></li>`).join('')}</ol>`
                        : '<p>No incoming transactions reported by Blockscout.</p>';
                } catch {
                    status = 503;
                    content += '<p>History unavailable. Try loading it again later.</p>';
                }
            }
        }
        return [status, `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Incoming Ledger transactions</title>` +
            `<meta name="viewport" content="width=device-width, initial-scale=1"></head><body><main><a href="/">Local node health</a>` +
            `<h1>Incoming Ledger transactions</h1>${content}</main></body></html>`];
    };
}
