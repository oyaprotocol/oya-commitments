import assert from 'node:assert/strict';
import test from 'node:test';
import { latestIndexedLedgerEvents as latest, topic } from '../src/ledger-log-positions.mjs';

const ledgerContract = `0x${'ab'.repeat(20)}`;
const profile = { chainId: 11155111, ledgerContract, viewRpc: { authorization: 'not-for-the-index' } };
const row = (block = 1, index = 0) => ({ address: { hash: ledgerContract }, topics: [topic],
    block_number: block, index, transaction_hash: `0x${'ef'.repeat(32)}` });
const page = (items, cursor = null) => Response.json({ items, next_page_params: cursor });
const unavailable = { status: 'unavailable', positions: [] };

test('one credential-free first page; latest 32 across sparse blocks and same-block events', async () => {
    const rows = Array.from({ length: 50 }, (_, i) => row(10000 - Math.floor(i / 2) * 100, 1 - i % 2));
    let calls = 0;
    const result = await latest(profile, (url, opts) => {
        calls++;
        assert.equal(url, `https://eth-sepolia.blockscout.com/api/v2/addresses/${ledgerContract}/logs?topic=${topic}`);
        assert.equal(opts.method, 'GET');
        assert.deepEqual(opts.headers, { accept: 'application/json' });
        assert.equal(opts.redirect, 'error');
        assert.equal(opts.credentials, 'omit');
        return page(rows, { block_number: 7600, index: 0 });
    });
    assert.equal(calls, 1);
    assert.equal(result.status, 'observed');
    assert.deepEqual(result.positions, rows.slice(0, 32).map(r => ({ block: r.block_number,
        transactionHash: r.transaction_hash, logIndex: r.index })));
});

test('distinguishes exhaustion, partial first page, and unavailable', async () => {
    assert.deepEqual(await latest(profile, () => page([])), { status: 'observed', positions: [] });
    assert.equal((await latest(profile, () => page([row()]))).status, 'observed');
    assert.equal((await latest(profile, () => page([row()], { index: 0 }))).status, 'partial');
    let calls = 0;
    for (const input of [{ ...profile, chainId: 31337 }, { ...profile, ledgerContract: '../secret' }]) {
        assert.deepEqual(await latest(input, () => { calls++; }), unavailable);
    }
    assert.equal(calls, 0);
});

test('rejects mismatched, malformed, removed, repeated, and out-of-order rows', async () => {
    for (const change of [{ address: { hash: `0x${'cd'.repeat(20)}` } }, { topics: ['0x00', topic] },
        { removed: true }, { index: -1 }, { block_number: '1' }, { transaction_hash: '0x1234' }]) {
        assert.deepEqual(await latest(profile, () => page([{ ...row(), ...change }])), unavailable);
    }
    for (const rows of [[row(), row()], [row(), row(2)], [row(), row(1, 1)], Array(51).fill(row())]) {
        assert.deepEqual(await latest(profile, () => page(rows)), unavailable);
    }
});

test('validates every row but displays only event signatures in topic0', async () => {
    const other = `0x${'ab'.repeat(32)}`;
    const skipped = { ...row(3), topics: [other, topic, null, null] };
    const match = { ...row(2), topics: [topic, null, null, null] };
    for (const topics of [[other, topic], [other, other, topic, null], [other, other, other, topic]]) {
        const result = await latest(profile, () => page([{ ...skipped, topics }, match]));
        assert.deepEqual(result, { status: 'observed', positions: [{ block: 2, logIndex: 0, transactionHash: match.transaction_hash }] });
    }
    for (const items of [[], [skipped]]) {
        assert.deepEqual(await latest(profile, () => page(items, { index: 0 })), { status: 'partial', positions: [] });
    }
    for (const change of [{ address: match.transaction_hash }, { transaction_hash: 'bad' }, { removed: true },
        { topics: [other] }, { topics: [topic, null, other] }, { topics: [other, topic, 'bad'] },
        { topics: [topic, null, null, null, null] }]) {
        assert.deepEqual(await latest(profile, () => page([{ ...skipped, ...change }])), unavailable);
    }
    // The retained rows descend (5, 4), but 4 crosses the skipped row at 3.
    assert.deepEqual(await latest(profile, () => page([row(5), skipped, row(4)])), unavailable);
});

test('rejects network failures, non-success, malformed and over-budget bodies', async () => {
    for (const load of [() => { throw new Error(); }, () => new Response(null, { status: 429 }),
        () => new Response('{'), () => Response.json({ items: [] }), () => new Response(' '.repeat(524289)),
        () => new Response(null, { headers: { 'content-length': '524289' } })]) {
        assert.deepEqual(await latest(profile, load), unavailable);
    }
});
