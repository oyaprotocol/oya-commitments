import { isMain } from '../src/is-main.mjs';
import { createServer } from 'node:http';
import { fetchDirectory } from './peer-directory.mjs';
import { loadProfile } from './operator-profile.mjs';
import { createHistoryView } from './operator-history-view.mjs';
import { operatorStatus } from './operator-status.mjs';
import { latestIndexedLedgerEvents } from '../src/ledger-log-positions.mjs';
import { fetchTurnedAway, renderSenders } from './operator-senders.mjs';

const refreshSeconds = 5;
const logsRefreshSeconds = 30;
const sendersRefreshSeconds = 60;
const labels = { role: 'Node role', mode: 'Mode', target: 'Inbox queue (target)', nodeAddress: 'Selected node',
    chainId: 'Chain', ledgerContract: 'Ledger · <a href="/transactions">Incoming transactions</a>', status: 'Status', reachable: 'Reachable', verified: 'Identity matches', healthy: 'Healthy' };

function text(value) {
    return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

async function registryPage(selected) {
    const nodes = await fetchDirectory();
    const matches = node => selected && node.nodeAddress.toLowerCase() === selected.toLowerCase();
    const identity = !selected ? 'No node address selected in this profile.' : nodes.some(matches)
        ? 'The selected address is listed.' : 'The selected address is not listed.';
    const rows = nodes.map(node => `<tr><td><code>${text(node.nodeAddress)}</code>${matches(node) ? ' (selected)' : ''}</td>` +
        `<td>${text(node.url)}</td></tr>`).join('');
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Testnet peer registry</title>
<meta name="viewport" content="width=device-width, initial-scale=1"></head><body><main><a href="/">Local node health</a>
<h1>Testnet peer registry</h1><p>Public address book from the Oya repository on GitHub. Listing does not indicate whether a node is online.</p>
<p>${identity}</p>${rows ? `<table><thead><tr><th>Node address</th><th>Inbox endpoint</th></tr></thead><tbody>${rows}</tbody></table>` : '<p>No entries in the testnet registry.</p>'}
<p>Read at ${new Date().toISOString()}. Reload to fetch again.</p></main></body></html>`;
}

async function sendersSection(profile) {
    if (profile.role !== 'worker') return '';
    let turnedAway = 'off';
    if (profile.inbox) {
        try { turnedAway = await fetchTurnedAway(profile.inbox, profile.target); } catch { turnedAway = 'unavailable'; }
    }
    return renderSenders(profile.allowedSigners, turnedAway);
}

async function observe(profile, senders) {
    const status = await operatorStatus(profile);
    const rows = Object.entries(labels).filter(([key]) => status[key] !== null).map(([key, label]) =>
        `<tr><th scope="row">${label}</th><td>${typeof status[key] === 'boolean'
            ? (status[key] ? '<span aria-hidden="true">✅</span> Yes' : 'No') : text(status[key])}</td></tr>`)
        .concat('<tr><th scope="row">Testnet peers</th><td><a href="/peers">View public registry</a></td></tr>').join('\n');
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Local node health</title>
<meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="refresh" content="${refreshSeconds}"></head>
<body><main><h1>Local node health</h1><p>${text(status.message)}</p><table><tbody>${rows}</tbody></table>
<p>Checked at ${new Date().toISOString()}. Refreshes every ${refreshSeconds} seconds.</p>${await senders()}<p><a href="/logs">Recent Ledger logs</a> — on Ethereum mainnet or Sepolia, opening this page sends the Ledger address and event topic to Blockscout. It refreshes every ${logsRefreshSeconds} seconds while open.</p></main></body></html>`;
}

// Input: validated positions for the selected chain and Ledger.
export function renderLatestEvents(positions) {
    if (!positions.length) return '<p>No matching Ledger events returned.</p>';
    const rows = positions.map(({ block, transactionHash, logIndex }) =>
        `<tr><td>${text(block)}</td><td><code>${text(transactionHash)}</code></td><td>${text(logIndex)}</td></tr>`).join('');
    return `<h2>Latest Ledger events</h2><p>Showing ${positions.length}, newest first.</p><table><thead><tr><th>Block</th><th>Transaction hash</th><th>Log index</th></tr></thead><tbody>${rows}</tbody></table>`;
}

async function recentLogs({ mode, chainId, ledgerContract }) {
    if (mode === 'ipfs') return '<p>Not applicable: this node uses IPFS only.</p>';
    const selected = `<p>Chain ${chainId} · Ledger <code>${text(ledgerContract)}</code></p>`;
    const { status, positions } = await latestIndexedLedgerEvents({ chainId, ledgerContract });
    if (status === 'unavailable') return selected + '<p>Ledger index unavailable. Events unknown.</p>';
    return selected + '<p>Source: Blockscout index (may lag the chain).</p>' +
        (status === 'partial' ? '<p>Partial result: more indexed events may exist.</p>' : '') +
        (status === 'partial' && !positions.length ? '<p>No matches on this page.</p>' : renderLatestEvents(positions));
}

async function logsPage(profile) {
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Recent Ledger logs</title>
<meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="refresh" content="${logsRefreshSeconds}"></head><body><main><a href="/">Local node health</a>
<h1>Recent Ledger logs</h1><p>Ledger Log events, not all transactions involving the contract.</p>${await recentLogs(profile)}
<p>Checked at ${new Date().toISOString()}. Refreshes every ${logsRefreshSeconds} seconds while this page is open.</p></main></body></html>`;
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
    const senders = cached(() => sendersSection(profile), sendersRefreshSeconds);
    const health = cached(() => observe(profile, senders), refreshSeconds);
    const logs = cached(() => logsPage(profile), logsRefreshSeconds);
    const server = createServer(async (req, res) => {
        const historyRoute = req.url === '/transactions';
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Content-Security-Policy', `default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action '${historyRoute ? 'self' : 'none'}'`);
        res.setHeader('Referrer-Policy', historyRoute ? 'same-origin' : 'no-referrer');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        const site = req.headers['sec-fetch-site'];
        if (req.headers.host !== `127.0.0.1:${server.address().port}` || site === 'cross-site') {
            return res.writeHead(403).end();
        } else if (historyRoute) {
            const submitted = req.method === 'POST';
            if (!submitted && req.method !== 'GET') return res.writeHead(405, { Allow: 'GET, POST' }).end();
            if (submitted && (site !== 'same-origin' || req.headers.origin !== `http://${req.headers.host}`)) {
                return res.writeHead(403).end('Submit the form from the local viewer.');
            }
            const [status, html] = await historyView(submitted);
            return res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' }).end(html);
        }
        if (req.method === 'GET' && req.url === '/peers') {
            try {
                const html = await registryPage(profile.nodeAddress);
                return res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(html);
            } catch { return res.writeHead(503).end('Testnet registry unavailable. Reload to retry.'); }
        }
        if (req.method !== 'GET') return res.writeHead(405, { Allow: 'GET' }).end();
        if (req.url !== '/' && req.url !== '/logs') return res.writeHead(404).end();
        try {
            const html = await (req.url === '/' ? health() : logs());
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(html);
        } catch { res.writeHead(503).end('View unavailable. Reload to retry.'); }
    });
    const historyView = createHistoryView(profile);
    server.on('error', () => { console.error('Cannot start local health view.'); process.exitCode = 1; });
    server.listen(0, '127.0.0.1', () => console.log(`http://127.0.0.1:${server.address().port}/`));
}

if (await isMain(import.meta)) {
    const args = process.argv.slice(2);
    if (args.length !== 2 || args[0] !== '--profile' || !args[1]) {
        console.error('Usage: operator-view.mjs --profile FILE');
        process.exitCode = 2;
    } else {
        try { serve(await loadProfile(args[1], 'view')); }
        catch { console.error('Invalid operator profile or public configuration.'); process.exitCode = 2; }
    }
}
