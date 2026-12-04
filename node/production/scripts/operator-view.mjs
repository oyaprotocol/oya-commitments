import { createServer } from 'node:http';
import { fetchDirectory } from './peer-directory.mjs';
import { loadProfile } from './operator-profile.mjs';
import { createHistoryView } from './operator-history-view.mjs';
import { operatorStatus } from './operator-status.mjs';

const refreshSeconds = 5;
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
        `<td>${text(node.url)}</td><td>${text(node.target)}</td></tr>`).join('');
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Testnet peer registry</title>
<meta name="viewport" content="width=device-width, initial-scale=1"></head><body><main><a href="/">Local node health</a>
<h1>Testnet peer registry</h1><p>Public address book from the Oya repository on GitHub. Listing does not indicate whether a node is online.</p>
<p>${identity}</p>${rows ? `<table><thead><tr><th>Node address</th><th>Inbox endpoint</th><th>Inbox target</th></tr></thead><tbody>${rows}</tbody></table>` : '<p>No entries in the testnet registry.</p>'}
<p>Read at ${new Date().toISOString()}. Reload to fetch again.</p></main></body></html>`;
}

async function observe(profile) {
    const status = await operatorStatus(profile);
    const rows = Object.entries(labels).filter(([key]) => status[key] !== null).map(([key, label]) =>
        `<tr><th scope="row">${label}</th><td>${typeof status[key] === 'boolean'
            ? (status[key] ? '<span aria-hidden="true">✅</span> Yes' : 'No') : text(status[key])}</td></tr>`)
        .concat('<tr><th scope="row">Testnet peers</th><td><a href="/peers">View public registry</a></td></tr>').join('\n');
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Local node health</title>
<meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="refresh" content="${refreshSeconds}"></head>
<body><main><h1>Local node health</h1><p>${text(status.message)}</p><table><tbody>${rows}</tbody></table>
<p>Checked at ${new Date().toISOString()}. Refreshes every ${refreshSeconds} seconds.</p></main></body></html>`;
}

function serve(profile) {
    let page, expires = 0;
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
        if (req.url !== '/') return res.writeHead(404).end();
        try {
            if (!page || performance.now() >= expires) {
                expires = Infinity; // Share one bounded health read across simultaneous requests.
                page = observe(profile).finally(() => { expires = performance.now() + refreshSeconds * 1000; });
            }
            const html = await page;
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(html);
        } catch { res.writeHead(503).end('Health view unavailable. Reload to retry.'); }
    });
    const historyView = createHistoryView(profile);
    server.on('error', () => { console.error('Cannot start local health view.'); process.exitCode = 1; });
    server.listen(0, '127.0.0.1', () => console.log(`http://127.0.0.1:${server.address().port}/`));
}

const args = process.argv.slice(2);
if (args.length !== 2 || args[0] !== '--profile' || !args[1]) {
    console.error('Usage: operator-view.mjs --profile FILE');
    process.exitCode = 2;
} else {
    try { serve(await loadProfile(args[1], 'status')); }
    catch { console.error('Invalid operator profile or public configuration.'); process.exitCode = 2; }
}
