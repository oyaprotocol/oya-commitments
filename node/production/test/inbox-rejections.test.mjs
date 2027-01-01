import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { Wallet } from 'ethers';
import { signJob } from '../src/inbox/protocol.mjs';
import { createInboxServer } from '../src/inbox/http.mjs';
import { describeRejection } from '../src/inbox/rejections.mjs';

async function fixture(t, allowedSigners) {
    const config = { target: 'test', execution: { mode: 'ipfs' }, leaseMs: 30000, allowedSigners };
    const store = { enqueue: async () => ({ requestId: randomUUID(), status: 'queued' }) };
    const logs = [];
    const server = createInboxServer({ config, workerToken: randomUUID(), store, log: record => logs.push(record) });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
    const post = async body => (await fetch(`http://127.0.0.1:${server.address().port}/v1/jobs`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).status;
    return { logs, rejected: () => logs.filter(record => record.event === 'job_rejected'), post };
}

test('a verified sender outside the allowlist is logged as sender_not_allowed', async t => {
    const allowed = Wallet.createRandom();
    const stranger = Wallet.createRandom();
    const f = await fixture(t, [allowed.address]);
    assert.equal(await f.post(await signJob(stranger, 'test', 'hello')), 403);
    assert.deepEqual(f.rejected(), [{ event: 'job_rejected', code: 'invalid_signed_job',
        reason: 'sender_not_allowed', sender: stranger.address.toLowerCase() }]);
    assert.equal(await f.post(await signJob(allowed, 'test', 'hello')), 202);
    assert.equal(f.rejected().length, 1);
});

test('a forged signer claim is never reported as the sender', async t => {
    const allowed = Wallet.createRandom();
    const forger = Wallet.createRandom();
    const f = await fixture(t, [allowed.address]);
    const job = await signJob(forger, 'test', 'hello');
    job.message.signer = Wallet.createRandom().address;
    assert.equal(await f.post(job), 403);
    assert.deepEqual(f.rejected(), [{ event: 'job_rejected', code: 'invalid_signed_job', reason: 'unverified_sender', sender: null }]);
    assert.equal(await f.post({ message: { signer: '<script>', text: 1 } }), 403);
    assert.equal(f.rejected()[1].sender, null);
    assert.ok(!JSON.stringify(f.logs).includes('<script>'));
});

test('an allowed sender with an expired job is logged as invalid_job', async t => {
    const allowed = Wallet.createRandom();
    const f = await fixture(t, [allowed.address]);
    assert.equal(await f.post(await signJob(allowed, 'test', 'late', { expiresAt: Date.now() - 1000 })), 400);
    assert.deepEqual(f.rejected(), [{ event: 'job_rejected', code: 'invalid_job_expiry',
        reason: 'invalid_job', sender: allowed.address.toLowerCase() }]);
});

test('rejection logging is capped per minute and resets with the request window', async t => {
    let now = 1000;
    t.mock.method(performance, 'now', () => now);
    const f = await fixture(t, [Wallet.createRandom().address]);
    const stranger = Wallet.createRandom();
    const job = await signJob(stranger, 'test', 'hello');
    for (let i = 0; i < 35; i++) assert.equal(await f.post(job), 403);
    assert.equal(f.rejected().length, 30);
    now += 60000;
    assert.equal(await f.post(job), 403);
    assert.equal(f.rejected().length, 31);
});

test('describeRejection handles malformed input without throwing', () => {
    for (const job of [undefined, null, [], 'x', {}, { message: null }, { message: { signer: 1 } },
        { message: { signer: '0x' + '1'.repeat(40), text: 'a', signature: 'z'.repeat(500) } }]) {
        assert.deepEqual(describeRejection(job, []), { reason: 'unverified_sender', sender: null });
    }
});
