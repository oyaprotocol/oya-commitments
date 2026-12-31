import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { Wallet } from 'ethers';
import { signJob } from '../src/inbox/protocol.mjs';
import { createInboxServer } from '../src/inbox/http.mjs';
import { createRejectionTally } from '../src/inbox/rejections.mjs';
import { createWorkerHealthServer } from '../src/inbox/worker.mjs';
import { fetchTurnedAway, readInboxToken, renderSenders, validateRejections } from '../scripts/operator-senders.mjs';

const cli = fileURLToPath(new URL('../scripts/operator-view.mjs', import.meta.url));

async function inbox(t, allowedSigners) {
    const config = { target: 'test', execution: { mode: 'ipfs' }, leaseMs: 30000, allowedSigners };
    const workerToken = randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', '');
    const server = createInboxServer({ config, workerToken, store: { enqueue: async () => ({ requestId: randomUUID(), status: 'queued' }) } });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
    const url = `http://127.0.0.1:${server.address().port}`;
    const post = (route, body, token) => fetch(`${url}${route}`, { method: 'POST',
        headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
    return { url, workerToken, post };
}

test('tally is bounded and its snapshot validates', () => {
    let tick = 0;
    const tally = createRejectionTally({ maxSenders: 2, now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++)) });
    const [a, b, c] = ['1', '2', '3'].map(digit => '0x' + digit.repeat(40));
    for (const sender of [a, a, b, c]) tally.record({ reason: 'sender_not_allowed', sender });
    tally.record({ reason: 'unverified_sender', sender: null });
    const snapshot = validateRejections(tally.snapshot('test'), 'test');
    assert.deepEqual(snapshot.senders.map(entry => [entry.sender, entry.count]), [[a, 2], [b, 1]]);
    assert.equal(snapshot.total, 5);
    assert.equal(snapshot.unverified, 1);
    assert.equal(snapshot.otherSenders, 1);
    for (const broken of [{ ...snapshot, total: 4 }, { ...snapshot, target: 'other' }, { ...snapshot, extra: 1 },
        { ...snapshot, senders: [{ ...snapshot.senders[0], sender: '<b>' }, snapshot.senders[1]] }]) {
        assert.throws(() => validateRejections(broken, 'test'));
    }
});

test('rejections endpoint needs the worker token and the right target', async t => {
    const allowed = Wallet.createRandom();
    const stranger = Wallet.createRandom();
    const f = await inbox(t, [allowed.address]);
    assert.equal((await f.post('/v1/jobs', await signJob(stranger, 'test', 'hi'))).status, 403);
    assert.equal((await f.post('/v1/worker/rejections', { target: 'test' })).status, 401);
    assert.equal((await f.post('/v1/worker/rejections', { target: 'other' }, f.workerToken)).status, 409);
    assert.equal((await f.post('/v1/worker/rejections', { target: 'test', more: 1 }, f.workerToken)).status, 400);
    const response = await f.post('/v1/worker/rejections', { target: 'test' }, f.workerToken);
    const snapshot = validateRejections(await response.json(), 'test');
    assert.deepEqual(snapshot.senders.map(entry => [entry.sender, entry.reason, entry.count]),
        [[stranger.address.toLowerCase(), 'sender_not_allowed', 1]]);
});

test('token file must be private and well formed', async t => {
    const dir = await mkdtemp(join(tmpdir(), 'operator-senders-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const file = join(dir, 'token');
    await writeFile(file, 'a'.repeat(43) + '\n', { mode: 0o600 });
    assert.equal(await readInboxToken(file), 'a'.repeat(43));
    await chmod(file, 0o640);
    await assert.rejects(readInboxToken(file));
    await writeFile(file, 'short', { mode: 0o600 });
    await chmod(file, 0o600);
    await assert.rejects(readInboxToken(file));
});

test('fetchTurnedAway refuses non-HTTPS remote inboxes and bad responses', async t => {
    const dir = await mkdtemp(join(tmpdir(), 'operator-senders-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const tokenFile = join(dir, 'token');
    await writeFile(tokenFile, 'b'.repeat(43), { mode: 0o600 });
    const reply = body => async () => new Response(JSON.stringify(body));
    await assert.rejects(fetchTurnedAway({ url: 'http://inbox.example/', tokenFile }, 'test', reply({})));
    await assert.rejects(fetchTurnedAway({ url: 'https://inbox.example/', tokenFile }, 'test', reply({ target: 'test' })));
    const good = createRejectionTally().snapshot('test');
    assert.deepEqual(await fetchTurnedAway({ url: 'https://inbox.example/', tokenFile }, 'test', reply(good)), good);
});

test('rendered section escapes values and explains each state', () => {
    const page = renderSenders(['0x' + '2'.repeat(40)], 'off');
    assert.match(page, /Allowed senders/);
    assert.match(page, /Add <code>inboxTokenFile<\/code>/);
    assert.match(renderSenders([], 'unavailable'), /None listed[\s\S]*Unavailable/);
    const tally = createRejectionTally();
    tally.record({ reason: 'sender_not_allowed', sender: '0x' + 'a'.repeat(40) });
    tally.record({ reason: 'unverified_sender', sender: null });
    const listed = renderSenders([], tally.snapshot('test'));
    assert.match(listed, /2 since the inbox started/);
    assert.match(listed, /not on the allowed list/);
    assert.match(listed, /Unverified senders: 1/);
});

test('viewer shows allowed and turned-away senders from a real inbox', { timeout: 20000 }, async t => {
    const allowed = Wallet.createRandom();
    const stranger = Wallet.createRandom();
    const f = await inbox(t, [allowed.address]);
    assert.equal((await f.post('/v1/jobs', await signJob(stranger, 'test', 'hi'))).status, 403);
    const dir = await mkdtemp(join(tmpdir(), 'operator-senders-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const config = { mode: 'ipfs', operationTimeoutMs: 1000, allowedSigners: [allowed.address] };
    const health = createWorkerHealthServer({ config, target: 'test', state: { status: 'idle', lastPollAt: new Date().toISOString() } });
    health.listen(0, '127.0.0.1');
    await once(health, 'listening');
    t.after(() => health.close());
    await writeFile(join(dir, 'node.json'), JSON.stringify(config));
    await writeFile(join(dir, 'worker.json'), JSON.stringify({ target: 'test', url: `${f.url}/` }));
    await writeFile(join(dir, 'token'), f.workerToken, { mode: 0o600 });
    const profile = join(dir, 'operator.json');
    await writeFile(profile, JSON.stringify({ version: 1, role: 'worker', nodeConfig: 'node.json', workerConfig: 'worker.json',
        healthUrl: `http://127.0.0.1:${health.address().port}/healthz`, inboxTokenFile: 'token' }), { mode: 0o600 });
    await chmod(dir, 0o700);
    const child = spawn(process.execPath, [cli, '--profile', profile], { stdio: ['ignore', 'pipe', 'pipe'] });
    t.after(() => child.kill());
    const [line] = await once(child.stdout, 'data');
    const page = await (await fetch(line.toString().trim())).text();
    assert.ok(page.includes(`<li><code>${allowed.address.toLowerCase()}</code></li>`), page);
    assert.ok(page.includes(`<code>${stranger.address.toLowerCase()}</code></td><td>1</td>`), page);
    assert.ok(!page.includes(f.workerToken));
});
