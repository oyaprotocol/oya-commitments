import assert from 'node:assert/strict';
import test from 'node:test';
import { Wallet } from 'ethers';
import { signJob } from '../src/inbox/protocol.mjs';
import { retainPublication, retainReport } from '../src/inbox/publication-store.mjs';
import { InboxStore } from '../src/inbox/store.mjs';
import { receiptBlockCid } from '../src/retrieval-attestation.mjs';

async function example() {
    const author = Wallet.createRandom();
    const job = await signJob(author, 'test', 'public message');
    const config = { target: 'test', allowedSigners: [author.address] };
    const bytes = Buffer.from(JSON.stringify(job.message));
    return { job, config, bytes, cid: receiptBlockCid(bytes) };
}

test('only the matching signed envelope reaches the publication store', async () => {
    const { job, config, bytes, cid } = await example();
    const calls = [];
    const rpc = async (url, options) => {
        calls.push(url);
        assert.equal(options.redirect, 'error');
        if (url.includes('block/put')) {
            assert.deepEqual([...options.body.keys()], ['file']);
            assert.equal(await options.body.get('file').text(), bytes.toString());
            return Response.json({ Key: cid });
        }
        if (url.includes('pin/ls')) return Response.json({ Keys: { [cid]: { Type: 'recursive' } } });
        return new Response(bytes);
    };
    await assert.rejects(retainPublication(job, receiptBlockCid(Buffer.from('other')), config, rpc),
        { code: 'publication_mismatch' });
    await assert.rejects(retainPublication({ ...job, requestId: crypto.randomUUID() }, cid, config, rpc),
        { code: 'invalid_signed_job' });
    await assert.rejects(retainPublication(job, cid, { ...config, allowedSigners: [] }, rpc));
    assert.deepEqual(calls, []);
    // A tighter admission limit applies to new jobs, not this accepted one.
    config.maxTextBytes = 1;
    // PostgreSQL jsonb may reorder keys.
    job.message = Object.fromEntries(Object.entries(job.message).reverse());
    await retainPublication(job, cid, config, rpc);
    assert.deepEqual(calls.map(call => new URL(call).pathname), ['/api/v0/block/put', '/api/v0/pin/ls', '/api/v0/block/get']);
});

test('bad report scope, bytes or size never reach Kubo', async () => {
    const day = '2026-12-01';
    const execution = { nodeAddress: 'sender', ledgerContract: 'ledger', chainId: 1 };
    const bytes = Buffer.from(JSON.stringify({ version: 1, sender: 'sender', day, chainId: 1,
        ledgerContract: 'ledger', validated: [], unconfirmed: [] }));
    const input = { day, execution, cid: receiptBlockCid(bytes), content: bytes.toString('base64') };
    const large = Buffer.concat([bytes, Buffer.alloc(131073 - bytes.length, 32)]);
    let calls = 0;
    for (const change of [{ day: '2026-12-02' }, { content: input.content + ' ' }, { cid: 'other' },
        { execution: { ...execution, chainId: 2 } }, { content: large.toString('base64'), cid: receiptBlockCid(large) }]) {
        await assert.rejects(retainReport({ ...input, ...change }, async () => { calls++; }), { code: 'invalid_report_content' });
    }
    assert.equal(calls, 0);
});

test('a put response alone cannot acknowledge retention', async () => {
    const { job, cid, config } = await example();
    const put = { Key: cid }, pin = { Keys: { [cid]: { Type: 'recursive' } } };
    for (const replies of [[{ Key: 'other' }], [put, { Keys: {} }], [put, pin, 'wrong bytes'], []]) {
        await assert.rejects(retainPublication(job, cid, config, async () => {
            if (!replies.length) throw new Error('unreachable');
            return Response.json(replies.shift());
        }), { code: 'publication_unavailable' });
        assert.equal(replies.length, 0);
    }
});

test('lost leases and replica failure prevent CID checkpoint writes', async () => {
    const { job, cid, config } = await example();
    for (const failure of ['first lease', 'replica', 'second lease', 'none']) {
        const calls = [];
        const step = label => {
            calls.push(label);
            if (failure === label) throw new Error(label);
        };
        const store = Object.assign(Object.create(InboxStore.prototype), {
            config, retain: async payload => { assert.equal(payload, job); step('replica'); },
            async mutate(id, lease, action) {
                step(calls.length ? 'second lease' : 'first lease');
                return action({ query: () => step('write') }, { payload: job });
            },
        });
        const save = store.checkpoint(job.requestId, crypto.randomUUID(), { cid });
        if (failure === 'none') assert.deepEqual(await save, { saved: true });
        else await assert.rejects(save, { message: failure });
        const order = ['first lease', 'replica', 'second lease', 'write'];
        assert.deepEqual(calls, failure === 'none' ? order : order.slice(0, order.indexOf(failure) + 1));
    }
});
