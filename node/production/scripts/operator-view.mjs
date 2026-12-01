import { createServer } from 'node:http';
import { loadProfile } from './operator-profile.mjs';
import { operatorStatus } from './operator-status.mjs';
import { quantity, readRpc } from './operator-balance.mjs';
import { blockQuantity, logPositions, topic } from '../src/ledger-log-positions.mjs';

const refreshSeconds = 5;
const labels = { role: 'Node role', mode: 'Mode', target: 'Inbox queue (target)', nodeAddress: 'Selected node',
    chainId: 'Chain', ledgerContract: 'Ledger', status: 'Status', reachable: 'Reachable', verified: 'Identity matches', healthy: 'Healthy' };

function text(value) {
    return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

async function observe(profile) {
    const status = await operatorStatus(profile);
    const rows = Object.entries(labels).filter(([key]) => status[key] !== null).map(([key, label]) =>
        `<tr><th scope="row">${label}</th><td>${typeof status[key] === 'boolean'
            ? (status[key] ? '<span aria-hidden="true">✅</span> Yes' : 'No') : text(status[key])}</td></tr>`).join('\n');
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Local node health</title>
<meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="refresh" content="${refreshSeconds}"></head>
<body><main><h1>Local node health</h1><p>${text(status.message)}</p><table><tbody>${rows}</tbody></table>
<p>Checked at ${new Date().toISOString()}. Refreshes every ${refreshSeconds} seconds.</p><p><a href="/logs">Recent Ledger logs</a> (on demand)</p></main></body></html>`;
}

const windowBlocks = 12;
async function recentLogs({ mode, chainId, ledgerContract, viewRpc }) {
    if (mode === 'ipfs') return '<p>Not applicable: this node uses IPFS only.</p>';
    const selected = `<p>Chain ${chainId} · Ledger <code>${text(ledgerContract)}</code></p>`;
    if (!viewRpc) return selected + '<p>RPC unavailable. Check the configured read endpoint.</p>';
    const signal = AbortSignal.timeout(5000);
    try {
        if (await quantity(viewRpc, signal, 1, 'eth_chainId', []) !== BigInt(chainId)) {
            return selected + '<p>Wrong chain. No logs requested.</p>';
        }
        const to = blockQuantity(await readRpc(viewRpc, signal, 2, 'eth_blockNumber', []));
        const from = Math.max(0, to - windowBlocks + 1);
        const logs = await readRpc(viewRpc, signal, 3, 'eth_getLogs', [{ address: ledgerContract, topics: [topic],
            fromBlock: `0x${from.toString(16)}`, toBlock: `0x${to.toString(16)}` }]);
        const positions = logPositions(logs, from, to, ledgerContract);
        const range = `<h2>Blocks ${from}–${to} (inclusive)</h2>`;
        if (!positions.length) return selected + range + '<p>No matching Ledger logs in this range.</p>';
        const shown = positions.slice(-32);
        const rows = shown.map(({ block, transactionHash, logIndex }) =>
            `<tr><td>${block}</td><td><code>${transactionHash}</code></td><td>${logIndex}</td></tr>`).join('');
        return selected + range + `<p>Showing the latest ${shown.length} of ${positions.length} matching logs.</p><table><thead><tr><th>Block</th><th>Transaction hash</th><th>Log index</th></tr></thead><tbody>${rows}</tbody></table>`;
    } catch { return selected + (signal.aborted ? '<p>RPC timed out. Logs unknown.</p>' : '<p>RPC unavailable or invalid reply. Logs unknown.</p>'); }
}

async function logsPage(profile) {
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Recent Ledger logs</title>
<meta name="viewport" content="width=device-width, initial-scale=1"></head><body><main><a href="/">Local node health</a>
<h1>Recent Ledger logs</h1><p>Ledger Log events, not all transactions involving the contract.</p>${await recentLogs(profile)}
<p>Checked at ${new Date().toISOString()}. Reload to check again. Results are shared for 30 seconds.</p></main></body></html>`;
}

function cached(read, seconds) {
    let page, expires = 0;
    return () => {
        if (!page || performance.now() >= expires) {
            expires = Infinity;
            page = read().finally(() => { expires = performance.now() + seconds * 1000; });
        }
        return page;
    };
}

function serve(profile) {
    const health = cached(() => observe(profile), refreshSeconds);
    const logs = cached(() => logsPage(profile), 30);
    const server = createServer(async (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
        res.setHeader('Referrer-Policy', 'no-referrer');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        if (req.headers.host !== `127.0.0.1:${server.address().port}` || req.headers['sec-fetch-site'] === 'cross-site') {
            return res.writeHead(403).end();
        }
        if (req.method !== 'GET') return res.writeHead(405, { Allow: 'GET' }).end();
        if (req.url !== '/' && req.url !== '/logs') return res.writeHead(404).end();
        try {
            const html = await (req.url === '/' ? health() : logs());
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(html);
        } catch { res.writeHead(503).end('View unavailable. Reload to retry.'); }
    });
    server.on('error', () => { console.error('Cannot start local health view.'); process.exitCode = 1; });
    server.listen(0, '127.0.0.1', () => console.log(`http://127.0.0.1:${server.address().port}/`));
}

const args = process.argv.slice(2);
if (args.length !== 2 || args[0] !== '--profile' || !args[1]) {
    console.error('Usage: operator-view.mjs --profile FILE');
    process.exitCode = 2;
} else {
    try { serve(await loadProfile(args[1], 'view')); }
    catch { console.error('Invalid operator profile or public configuration.'); process.exitCode = 2; }
}
