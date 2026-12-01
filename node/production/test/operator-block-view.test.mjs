import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createBlockView } from '../scripts/operator-block-view.mjs';

const ledger = `0x${'ab'.repeat(20)}`, sender = `0x${'12'.repeat(20)}`;
const blockHash = `0x${'cd'.repeat(32)}`, hashes = ['1', '2', '3', '4'].map(n => `0x${n.repeat(64)}`);
const marker = 'fixture-only-read-endpoint';
const emptyRoot = '0x56e81f171bcc55a6ff8345e692c0f86e5b48e01b996cadc001622fb5e363b421';
const localNavigation = { headers: { 'Sec-Fetch-Site': 'same-origin' } };
const block = () => ({ number: '0x2a', hash: blockHash, transactionsRoot: hashes[2], receiptsRoot: hashes[3], transactions: hashes.slice() });
const receipts = () => [ledger, ledger, sender, null].map((to, i) => ({ to, from: sender, blockNumber: '0x2a', blockHash,
    transactionHash: hashes[i], transactionIndex: `0x${i}`, status: i === 1 ? '0x0' : '0x1',
    logs: i === 0 || i === 2 ? [{ address: ledger }] : [] }));

async function fixture(t) {
    const calls = [];
    const f = { chain: '0x1', block: block(), receipts: receipts().reverse() };
    const server = createServer(async (req, res) => {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const { id, method, params } = JSON.parse(Buffer.concat(chunks));
        calls.push({ method, params, auth: req.headers.authorization, path: req.url });
        if (f.intercept?.(method, res)) return;
        const result = { eth_chainId: f.chain, eth_getBlockByNumber: f.block, eth_getBlockReceipts: f.receipts }[method];
        res.end(JSON.stringify({ jsonrpc: '2.0', id, result }));
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
    const rpcUrl = `http://127.0.0.1:${server.address().port}/${marker}`;
    const profile = { mode: 'ledger', chainId: 1, ledgerContract: ledger, viewRpc: { rpcUrl, authorization: marker } };
    return Object.assign(f, { calls, rpcUrl, profile, view: createBlockView(profile) });
}

async function startViewer(t, f, ipfs = false) {
    const directory = await mkdtemp(join(tmpdir(), 'block-view-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    await writeFile(join(directory, 'node.json'), JSON.stringify(ipfs ? { mode: 'ipfs' } :
        { chainId: 1, ledgerContract: ledger, rpcUrl: f.rpcUrl }));
    const profile = join(directory, 'profile.json');
    await writeFile(profile, JSON.stringify({ version: 1, role: 'direct', healthUrl: 'http://127.0.0.1:1/healthz',
        nodeConfig: 'node.json', ...(!ipfs && { nodeAddress: sender, balanceRpc: { url: f.rpcUrl, authorization: marker } }) }), { mode: 0o600 });
    const script = fileURLToPath(new URL('../scripts/operator-view.mjs', import.meta.url));
    const child = spawn(process.execPath, [script, '--profile', profile], { stdio: ['ignore', 'pipe', 'inherit'] });
    t.after(() => child.kill());
    const [line] = await once(child.stdout, 'data');
    return String(line).trim();
}

test('health and the form are offline; a chosen block shows direct receipt outcomes in block order', { timeout: 15000 }, async t => {
    const f = await fixture(t), url = await startViewer(t, f);
    assert.match(await (await fetch(url)).text(), /href="\/transactions">Inspect direct transactions/);
    const form = await fetch(url + 'transactions');
    assert.match(form.headers.get('content-security-policy'), /form-action 'self'/);
    assert.match(await form.text(), /Block number \(blank for latest\)/);
    for (const [options, status] of [[{ method: 'POST' }, 405], [{ headers: { 'Sec-Fetch-Site': 'cross-site' } }, 403],
        [{ headers: { 'Sec-Fetch-Site': 'same-site' } }, 403], [{}, 403]]) {
        assert.equal((await fetch(url + 'transactions?block=42', options)).status, status);
    }
    assert.equal((await fetch(url + 'transactions?block=0x2a', localNavigation)).status, 400);
    assert.deepEqual(f.calls, []);
    const answer = await fetch(url + 'transactions?block=42', localNavigation);
    assert.equal(answer.status, 200);
    const html = (await answer.text()).replaceAll('<wbr>', '');
    assert.match(html, /Block 42/);
    assert.ok(html.includes(blockHash));
    assert.match(html, /2 direct of 4 transactions/);
    assert.ok(html.includes(`<td>0</td><td>Succeeded</td><td><code>${hashes[0]}`));
    assert.ok(html.includes(`<td>1</td><td>Failed</td><td><code>${hashes[1]}`));
    assert.ok(html.indexOf(hashes[0]) < html.indexOf(hashes[1]));
    for (const absent of [hashes[2], hashes[3], marker]) assert.ok(!html.includes(absent));
    assert.deepEqual(f.calls.map(c => [c.method, c.params]), [['eth_chainId', []], ['eth_getBlockByNumber', ['0x2a', false]],
        ['eth_getBlockReceipts', [blockHash]]]);
    assert.ok(f.calls.every(c => c.auth === marker && c.path === `/${marker}`));
});

test('latest, empty, unavailable and wrong chain are distinct; the next read can recover', async t => {
    const f = await fixture(t), run = () => f.view('/transactions?block=');
    f.chain = '0x2';
    assert.match((await run())[1], /Wrong chain/);
    assert.equal(f.calls.length, 1);
    f.chain = '0x1'; f.block = null;
    assert.equal((await run())[0], 404);
    f.block = { ...block(), transactions: [], transactionsRoot: emptyRoot, receiptsRoot: emptyRoot };
    assert.match((await run())[1], /No direct Ledger transactions in this block\. Transactions checked: 0/);
    assert.deepEqual(f.calls.at(-1).params, ['latest', false]);
    f.block = block(); f.receipts = receipts().map(r => ({ ...r, to: null }));
    assert.match((await run())[1], /No direct Ledger transactions in this block\. Transactions checked: 4/);
    f.receipts = receipts();
    assert.match((await run())[1], /Succeeded/);
    const ipfs = await startViewer(t, f, true), count = f.calls.length;
    assert.match(await (await fetch(ipfs + 'transactions?block=42', localNavigation)).text(), /IPFS only/);
    assert.equal(f.calls.length, count);
});

test('mismatched, missing or malformed receipt data never produces an empty or partial table', async t => {
    const f = await fixture(t);
    for (const mutate of [r => r.pop(), r => { r[1] = r[0]; }, r => { r[1].blockHash = hashes[0]; },
        r => { r[1].blockNumber = '0x2b'; }, r => { r[1].transactionHash = hashes[3]; }, r => { r[1].transactionIndex = '0x40'; },
        r => { delete r[3].to; }, r => { delete r[2].from; }, r => { r[3].status = '0x2'; }, r => { r[1].status = '0x2'; }, r => { r[1].from = '<bad>'; }]) {
        f.receipts = receipts(); mutate(f.receipts);
        const [status, html] = await f.view('/transactions?block=42');
        assert.equal(status, 503); assert.match(html, /Transactions unknown/); assert.doesNotMatch(html, /<table>|No direct Ledger transactions|<bad>/);
    }
    for (const change of [{ transactions: [], receiptsRoot: emptyRoot }, { transactionsRoot: emptyRoot }, { receiptsRoot: null },
        { transactions: [hashes[0], hashes[0]] }, { transactions: [42] }, { number: '0x2b' }, { hash: 'latest' }]) {
        f.block = { ...block(), ...change };
        const before = f.calls.length;
        assert.equal((await f.view('/transactions?block=42'))[0], 503);
        assert.equal(f.calls.length - before, 2);
    }
});

test('busy, unsupported or oversized reads are bounded without falling back to individual transactions', { timeout: 12000 }, async t => {
    const f = await fixture(t);
    const waiting = Promise.withResolvers();
    f.intercept = (method, res) => {
        if (method !== 'eth_getBlockReceipts') return false;
        waiting.resolve(() => res.end('{}')); return true;
    };
    const first = f.view('/transactions?block=42');
    const release = await waiting.promise;
    const second = f.view('/transactions?block=42');
    assert.equal((await f.view('/transactions?block=43'))[0], 429);
    release();
    assert.match((await first)[1], /Block 42/);
    assert.equal((await first)[0], 503); assert.deepEqual(await first, await second); assert.equal(f.calls.length, 3);
    f.intercept = undefined;
    f.receipts = receipts(); f.receipts[0].padding = 'x'.repeat(70_000);
    assert.equal((await f.view('/transactions?block=42'))[0], 200);
    f.receipts[0].padding = 'x'.repeat(1024 * 1024);
    assert.equal((await f.view('/transactions?block=42'))[0], 503);
    f.intercept = (method, res) => {
        if (method !== 'eth_getBlockReceipts') return false;
        res.writeHead(200); res.write('{'); return true;
    };
    assert.match((await f.view('/transactions?block=42'))[1], /timed out/);
    assert.equal(f.calls.length, 12);
});
