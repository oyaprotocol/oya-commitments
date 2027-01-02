import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Wallet } from 'ethers';
import { parseInboxConfig } from '../src/inbox/config.mjs';
import { createEvidenceReader, evidenceAuthorization, evidencePath } from '../src/inbox/evidence.mjs';
import { createInboxServer } from '../src/inbox/http.mjs';
import { hostedEvidenceEnabled } from '../src/inbox/main.mjs';
import { createMyceliumCheck } from '../src/mycelium/check.mjs';
import { checkMyceliumEvidence } from '../src/mycelium/worker.mjs';
import { saveNewPeerJob, signPeerJob, submitSavedPeerJob } from '../src/peers/send.mjs';
import { receiptBlockCid } from '../src/retrieval-attestation.mjs';
import roster from '../peers/testnet-directory.json' with { type: 'json' };
import { services } from './fixtures/mycelium-services.mjs';

const secret = () => randomBytes(32).toString('base64url');
const target = 'sender';
const bytes = Buffer.from('remote evidence');
const cid = receiptBlockCid(bytes);
const cat = evidencePath + '/api/v0/cat?arg=';

async function inbox(t, upstream) {
    const workerToken = secret();
    const authorization = evidenceAuthorization(workerToken, target);
    const readEvidence = upstream && createEvidenceReader(workerToken, target, upstream);
    const server = createInboxServer({ config: { target }, workerToken, readEvidence, store: {} });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => { server.closeAllConnections(); server.close(); });
    const url = 'http://127.0.0.1:' + server.address().port;
    const post = (path = cat + cid, options = {}) => fetch(url + path, {
        method: 'POST', headers: { authorization }, signal: AbortSignal.timeout(5000), ...options,
    });
    return { workerToken, authorization, url, post };
}

test('only a designated hosted Ledger inbox enables reads automatically and the operator may override', async () => {
    const nodeAddress = Wallet.createRandom().address;
    const input = { target, execution: { nodeAddress }, allowedSigners: [nodeAddress] };
    const config = parseInboxConfig(input);
    assert.equal(await hostedEvidenceEnabled(config, true), false);
    for (const record of roster) {
        const entry = parseInboxConfig({ ...input, execution: { nodeAddress: record.nodeAddress } });
        assert.equal(await hostedEvidenceEnabled(entry, true), record.mycelium === true);
        assert.equal(await hostedEvidenceEnabled({ ...entry, myceliumEvidence: false }, true), false);
    }
    const enabled = parseInboxConfig({ ...input, myceliumEvidence: true });
    assert.equal(await hostedEvidenceEnabled(enabled, false), false);
    assert.equal(await hostedEvidenceEnabled(enabled, true), true);
    assert.throws(() => parseInboxConfig({ ...input, myceliumEvidence: 'true' }));
    assert.throws(() => parseInboxConfig({ ...input, execution: { mode: 'ipfs' }, myceliumEvidence: true }));
});

test('the scoped reader accepts only one raw CID and sends no credentials or arbitrary options to Kubo', async t => {
    const calls = [];
    const { post, workerToken } = await inbox(t, async (url, options) => {
        calls.push({ url, options });
        return new Response(bytes);
    });
    for (const value of ['', 'Bearer ' + workerToken, evidenceAuthorization(workerToken, 'another'), evidenceAuthorization(secret(), target)]) {
        assert.equal((await post(undefined, { headers: { authorization: value } })).status, 401);
    }
    assert.equal((await post('/v1/worker/claim')).status, 401);
    assert.equal((await post(evidencePath + '/api/v0/pin/add?arg=' + cid)).status, 404);
    assert.equal((await post(undefined, { method: 'GET' })).status, 405);
    assert.equal((await post(undefined, { body: '{}' })).status, 400);
    for (const bad of ['', cid.toUpperCase(), cid + '&arg=' + cid, cid + '&offline=true', cid + '/path',
        cid.replace('bafkrei', 'bafybei'), cid.slice(0, -1) + 'b']) {
        assert.equal((await post(cat + bad)).status, 400);
    }
    assert.equal(calls.length, 0);
    const response = await post();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'http://publication.invalid:5001/api/v0/block/get?arg=' + cid);
    assert.equal(calls[0].options.redirect, 'error');
    assert.equal(calls[0].options.body, undefined);
    assert.deepEqual(calls[0].options.headers, { 'content-type': 'application/json' });
    const disabled = await inbox(t);
    assert.equal((await disabled.post()).status, 404);
});

test('missing, corrupt and oversize blocks return only a retryable error and concurrent reads are bounded', async t => {
    const gate = Promise.withResolvers(), ready = Promise.withResolvers();
    const replies = [new Response('private', { status: 500 }), new Response('wrong'), new Response(Buffer.alloc(131073))];
    let pending = 0;
    const { post } = await inbox(t, async () => {
        if (replies.length) return replies.shift();
        if (++pending === 2) ready.resolve();
        await gate.promise;
        return new Response(bytes);
    });
    for (let i = 0; i < 3; i++) {
        const response = await post();
        assert.equal(response.status, 503);
        assert.deepEqual(await response.json(), { error: 'evidence_unavailable' });
    }
    const started = [post(), post()];
    try {
        await ready.promise;
        assert.equal((await post()).status, 503);
    } finally { gate.resolve(); }
    for (const result of await Promise.all(started)) assert.equal(result.status, 200);
    assert.equal((await post()).status, 200);
});

test('a remote logged signal unavailable offline verifies via the hosted reader without resubmission', async t => {
    const f = await services(t, { remote: true });
    const directory = await mkdtemp(join(tmpdir(), 'mycelium-hosted-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const blocks = new Map();
    const host = await inbox(t, async url => new Response(blocks.get(new URL(url).searchParams.get('arg'))));
    const check = settings => createMyceliumCheck({ day: '2030-01-12', sender: f.reporter.address, roster: f.nodes, settings });
    const offline = check(f.settings);
    const hosted = check({ ...f.settings, ipfsUrl: host.url + evidencePath, ipfsAuthorization: host.authorization });
    for (const { origin, nodeAddress, text } of offline.signals.slice(1)) {
        const saved = await signPeerJob({ origin, nodeAddress }, text, f.reporter);
        const file = join(directory, nodeAddress);
        await saveNewPeerJob(file, saved);
        await submitSavedPeerJob(saved);
        const result = f.jobs.get(saved.job.requestId).result;
        blocks.set(result.cid, f.bytes.get(result.cid));
        f.bytes.delete(result.cid);
        assert.equal((await offline.observe(nodeAddress, file)).status, 'evidence_unavailable');
        const observed = await hosted.observe(nodeAddress, file);
        if (nodeAddress === f.targets.remote) assert.deepEqual(observed, { node: nodeAddress, tx: result.transactionHash });
        else assert.deepEqual(observed, { node: nodeAddress, status: 'evidence_mismatch' });
    }
    assert.equal(f.submissions.length, 2);
    assert.equal(f.broadcasts.length, 2);
});

test('deployment verification uses the automatic reader, preserves custom settings and rejects conflicts', async t => {
    const dir = await mkdtemp(join(tmpdir(), 'mycelium-reader-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const host = await inbox(t, async () => new Response(bytes));
    const files = ['node', 'worker', 'secrets', 'evidence'].map(name => join(dir, name));
    const write = (index, value) => writeFile(files[index], JSON.stringify(value), { mode: 0o600 });
    await write(0, { mode: 'ledger' });
    await write(1, { target, url: host.url });
    await write(2, { workerToken: host.workerToken });
    const f = await services(t);
    f.bytes.set(cid, bytes);
    const inspect = async settings => {
        await write(3, { rpcUrl: f.settings.rpcUrl, ...settings });
        return checkMyceliumEvidence([...files, cid], AbortSignal.timeout(3000));
    };
    assert.deepEqual(await inspect({}), { reader: 'hosted', status: 'verified', cid });
    assert.equal((await inspect({ ipfsUrl: 'http://127.0.0.1:1' })).reader, 'hosted');
    assert.equal((await inspect({ ipfsUrl: f.settings.ipfsUrl, useHostedIpfs: false })).reader, 'custom');
    assert.equal((await inspect({ ipfsUrl: f.settings.ipfsUrl, ipfsAuthorization: 'fixture' })).reader, 'custom');
    f.bytes.set(cid, Buffer.from('wrong message'));
    await assert.rejects(inspect({ ipfsUrl: f.settings.ipfsUrl, useHostedIpfs: false }));
    for (const invalid of [{ ipfsUrl: [host.url] }, { ipfsAuthorization: 'fixture' }, { useHostedIpfs: false }, { useHostedIpfs: 'yes' },
        { ipfsUrl: 'https://reader.example.invalid', useHostedIpfs: true }]) await assert.rejects(inspect(invalid));
    await write(2, { workerToken: secret() });
    await assert.rejects(inspect({}));
});
