import assert from 'node:assert/strict';
import test from 'node:test';
import { createHistoryView } from '../scripts/operator-history-view.mjs';

const ledger = `0x${'ab'.repeat(20)}`;
const profile = { mode: 'ledger', chainId: 1, ledgerContract: ledger };
const items = Array.from({ length: 12 }, (_, i) => ({ hash: `0x${(12 - i).toString(16).padStart(64, '0')}`,
    to: { hash: `0x${'AB'.repeat(20)}` }, status: 'fixture-private-detail' }));

for (const [chainId, host, explorer] of [[1, 'eth.blockscout.com', 'etherscan.io'],
    [11155111, 'eth-sepolia.blockscout.com', 'sepolia.etherscan.io']]) {
    test(`chain ${chainId}: disclose before lookup, cap incoming links in index order`, async () => {
        const calls = [];
        const view = createHistoryView({ ...profile, chainId }, async (...args) => {
            calls.push(args); return Response.json({ items: [{ to: null, created_contract: { hash: ledger } }, ...items], next_page_params: { ignored: 1 } });
        });
        const [, form] = await view(false);
        assert.ok(form.includes(host) && form.includes(ledger));
        assert.equal(calls.length, 0);
        const [status, html] = await view(true);
        assert.equal(status, 200);
        assert.equal(calls.length, 1);
        const [[url, options]] = calls;
        assert.equal(url, `https://${host}/api/v2/addresses/${ledger}/transactions?filter=to`);
        assert.deepEqual(options.headers, { accept: 'application/json' });
        assert.equal(options.redirect, 'error'); assert.equal(options.credentials, 'omit');
        assert.ok(options.signal instanceof AbortSignal);
        assert.deepEqual([...html.matchAll(/href="(https:[^"]+)"/g)].map(m => m[1]),
            items.slice(0, 10).map(item => `https://${explorer}/tx/${item.hash}`));
        assert.doesNotMatch(html, /fixture-private-detail|Succeeded|Failed|block number/i);
    });
}

test('unsupported selections do not look up history', async () => {
    let calls = 0;
    for (const selection of [{ mode: 'ipfs' }, { ...profile, chainId: 31337 }]) {
        const [, html] = await createHistoryView(selection, () => calls++)(true);
        assert.doesNotMatch(html, /<form|etherscan/);
    }
    assert.equal(calls, 0);
});

test('distinguishes an empty index from malformed, oversized and unavailable replies', async () => {
    for (const reply of [Response.json({}), Response.json({ items: [...items, items[0]] }),
        Response.json({ items: [{ ...items[0], to: null }] }), Response.json({ items: [{ ...items[0], hash: '<bad>' }] }),
        new Response('{'), new Response('x'.repeat(1024 * 1024 + 1)), new Response('', { status: 429 }),
        new Response('{}', { headers: { 'content-length': 2000000 } })]) {
        const [status, html] = await createHistoryView(profile, () => reply)(true);
        assert.equal(status, 503); assert.doesNotMatch(html, /No incoming|<ol>|<bad>/);
    }
    const [, empty] = await createHistoryView(profile, () => Response.json({ items: [] }))(true);
    assert.match(empty, /No incoming transactions reported/);
});

test('concurrent submissions share a lookup and can retry after failure', async () => {
    const gate = Promise.withResolvers();
    let calls = 0;
    const view = createHistoryView(profile, () => ++calls === 1 ? gate.promise : Response.json({ items }));
    const a = view(true), b = view(true);
    gate.reject(new Error('private fixture'));
    assert.deepEqual(await a, await b); assert.equal((await a)[0], 503);
    assert.doesNotMatch((await a)[1], /private fixture/);
    assert.equal((await view(true))[0], 200); assert.equal(calls, 2);
});
