import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { chmod, cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { SEPOLIA_DEFAULTS } from '../src/defaults.mjs';
import { evidenceAuthorization, evidencePath } from '../src/inbox/evidence.mjs';
import { validateJob } from '../src/inbox/protocol.mjs';
import { fixture } from './runtime-fixture.mjs';

const jsonFile = (path, value) => writeFile(path, JSON.stringify(value), { mode: 0o600 });
async function listen(server) {
    server.listen(0, '127.0.0.1'); await once(server, 'listening');
    return `http://127.0.0.1:${server.address().port}`;
}
async function until(testCondition) {
    const timeout = AbortSignal.timeout(10000);
    for (;;) {
        timeout.throwIfAborted();
        const value = await testCondition();
        if (value) return value;
        await delay(20, undefined, { signal: timeout });
    }
}

// Replace *only* the day-loop export inside a private image-layout fixture. Exercise
// the real worker CLI, narrowed message signer, ordinary claim/checkpoint/complete and shutdown.
const observer = `
import { signJob } from '../inbox/protocol.mjs';
import { createInboxClient } from '../inbox/http.mjs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
export async function runMyceliumDays({ directory, roster, signer, settings, signal }) {
    if (Object.keys(signer).sort().join() !== 'address,signMessage' ||
        settings.rpcAuthorization !== 'fixture-reader' ||
        settings.chainId !== 11155111 || settings.ledgerContract.toLowerCase() !== '${SEPOLIA_DEFAULTS.ledgerContract.toLowerCase()}') throw Error();
    const { nodeAddress, url } = roster[0];
    if (settings.ipfsUrl !== new URL(url).origin + '${evidencePath}') throw Error();
    const proof = await fetch(settings.ipfsUrl + '/fixture', { headers: { authorization: settings.ipfsAuthorization } });
    if (!proof.ok) throw Error();
    const api = createInboxClient(new URL(url).origin);
    await api('/v1/jobs', await signJob(signer, nodeAddress.toLowerCase(), 'Self signal'), signal);
    if (!signal.aborted) await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
    await fetch(new URL('/fixture/drain', url), { signal: AbortSignal.timeout(5000) });
    await writeFile(join(directory, 'drained'), 'ok', { mode: 0o600 });
}`;

async function setup(t) {
    const f = await fixture(t, { chainId: SEPOLIA_DEFAULTS.chainId, ledgerContract: SEPOLIA_DEFAULTS.ledgerContract });
    const dir = await mkdtemp(join(await realpath(tmpdir()), 'oya-mycelium-worker-'));
    const app = join(dir, 'app'), journal = join(dir, 'journal'), evidence = join(dir, 'reader.json');
    t.after(() => rm(dir, { recursive: true, force: true }));
    await cp(new URL('../src/', import.meta.url), join(app, 'src'), { recursive: true });
    await symlink(new URL('../node_modules', import.meta.url), join(app, 'node_modules'), 'dir');
    await mkdir(join(app, 'peers')); await mkdir(journal, { mode: 0o700 });
    const days = join(app, 'src/mycelium/days.mjs');
    await writeFile(days, observer);
    const token = randomBytes(32).toString('base64url');
    const events = [], queue = [], results = [], drain = Promise.withResolvers(), release = Promise.withResolvers();
    const inbox = createServer(async (req, res) => {
        try {
            events.push(req.url);
            if (req.url === '/fixture/drain') { drain.resolve(); await release.promise; res.end(); return; }
            if (req.url === evidencePath + '/fixture') {
                assert.equal(req.headers.authorization, evidenceAuthorization(token, 'worker'));
                res.end(); return;
            }
            const chunks = []; for await (const chunk of req) chunks.push(chunk);
            const body = Buffer.concat(chunks).toString();
            let result;
            if (req.url === '/rpc' || req.url.startsWith('/api/v0/add?')) {
                const rpc = req.url === '/rpc';
                assert.equal(req.headers.authorization, rpc ? 'fixture-writer-rpc' : 'fixture-writer-ipfs');
                const reply = await f.transport(rpc ? f.config.rpc.url : f.config.ipfs.url, { body });
                res.writeHead(reply.status); res.end(await reply.text()); return;
            }
            const data = JSON.parse(body);
            if (req.url === '/v1/jobs') {
                assert.equal(req.headers.authorization, undefined);
                await validateJob(data, { target: f.wallet.address.toLowerCase(), allowedSigners: [f.wallet.address] });
                queue.push({ job: data, requestId: data.requestId, lease: randomUUID(), attempts: 1, checkpoint: {} });
                result = { status: 'queued', requestId: data.requestId };
            } else {
                assert.equal(req.headers.authorization, 'Bearer ' + token);
                if (req.url === '/v1/worker/claim') result = { work: queue.shift() ?? null, leaseMs: 3000 };
                else if (req.url === '/v1/worker/retain' || req.url === '/v1/worker/checkpoint') result = { saved: true };
                else if (req.url === '/v1/worker/complete') { results.push(data.result); result = {}; }
                else assert.fail('Unexpected worker route');
            }
            res.end(JSON.stringify(result));
        } catch { res.writeHead(500); res.end(); }
    });
    const url = await listen(inbox);
    t.after(() => { release.resolve(); inbox.closeAllConnections(); return new Promise(resolve => inbox.close(resolve)); });
    const probe = createServer(); await listen(probe); const port = probe.address().port; await new Promise(r => probe.close(r));
    const health = async () => { try { return await (await fetch(`http://127.0.0.1:${port}/healthz`)).json(); } catch { return {}; } };
    const args = ['node.json', 'node.env', 'worker.json', 'worker-secrets.json'].map(name => join(dir, name));
    const node = { mode: 'ledger', port, allowedSigners: [f.wallet.address], rpcUrl: url + '/rpc', ipfsUrl: url };
    const entry = { url: url + '/v1/jobs', nodeAddress: f.wallet.address, mycelium: true };
    const registry = join(app, 'peers/testnet-directory.json');
    const worker = { target: 'worker', url, pollIntervalMs: 1000 };
    await jsonFile(registry, [entry]); await jsonFile(args[0], node); await jsonFile(args[2], worker);
    await writeFile(args[1], `OYA_NODE_PRIVATE_KEY=${f.wallet.privateKey}\nOYA_RPC_AUTHORIZATION=fixture-writer-rpc\nOYA_IPFS_AUTHORIZATION=fixture-writer-ipfs\n`, { mode: 0o600 });
    await jsonFile(args[3], { workerToken: token });
    await jsonFile(evidence, { rpcUrl: url + '/reader', ipfsUrl: url, rpcAuthorization: 'fixture-reader' });
    const enabled = ['--mycelium-days', journal, evidence];
    function start(extra = enabled, script = 'src/inbox/worker.mjs') {
        const child = spawn(process.execPath, [join(app, script), ...args, ...extra], { cwd: dir, env: { HOME: dir, TMPDIR: dir } });
        const stopped = once(child, 'close');
        let output = ''; for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output += chunk; });
        t.after(async () => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); await stopped; });
        return { child, stopped, output: () => output, noLeaks() {
            for (const secret of [token, evidenceAuthorization(token, 'worker'), f.wallet.privateKey,
                'fixture-reader', 'fixture-writer', 'secret-marker']) assert.ok(!output.includes(secret));
        } };
    }
    return { f, dir, days, journal, evidence, events, results, drain, release, health, args, node, worker, entry, registry, enabled, start };
}

test('opt-in runs in the serving worker, handles self through the queue, and drains SIGTERM before closing health', { timeout: 15000 }, async t => {
    const s = await setup(t), p = s.start();
    await until(() => s.results.length);
    assert.equal(s.results[0].status, 'logged');
    assert.equal(s.f.state.uploads, 1); assert.equal(s.events.filter(path => path === '/v1/jobs').length, 1);
    const health = await until(async () => { const h = await s.health(); return h.completed === 1 && h; });
    assert.equal(health.status, 'idle'); assert.equal(health.role, 'worker'); assert.equal(health.mycelium, 'running');
    p.child.kill('SIGTERM'); await s.drain.promise;
    try { assert.equal((await s.health()).status, 'shutting_down'); } finally { s.release.resolve(); }
    assert.deepEqual(await p.stopped, [0, null]);
    assert.equal(await readFile(join(s.journal, 'drained'), 'utf8'), 'ok'); p.noLeaks();
});

test('an observer error leaves ordinary polling healthy and does not expose the error', { timeout: 15000 }, async t => {
    const s = await setup(t);
    await writeFile(s.days, "export async function runMyceliumDays() { throw Error('secret-marker'); }");
    const p = s.start();
    await until(async () => { const h = await s.health(); return h.status === 'idle' && h.mycelium === 'interrupted'; });
    await until(() => s.events.filter(path => path === '/v1/worker/claim').length >= 2);
    p.child.kill('SIGINT'); assert.deepEqual(await p.stopped, [0, null]);
    assert.match(p.output(), /mycelium_interrupted/); p.noLeaks();
});

test('the default worker needs no observer, registry, journal or evidence config', { timeout: 15000 }, async t => {
    const s = await setup(t);
    for (const path of [s.days, s.evidence, s.registry, s.journal]) await rm(path, { recursive: true });
    const p = s.start([]);
    const health = await until(async () => { const h = await s.health(); return h.status === 'idle' && h; });
    assert.ok(!Object.hasOwn(health, 'mycelium'));
    p.child.kill(); assert.deepEqual(await p.stopped, [0, null]);
    assert.ok(s.events.every(path => path === '/v1/worker/claim')); assert.doesNotMatch(p.output(), /mycelium/);
});

test('explicit invalid settings reject before claims or sends; a reception snapshot cannot designate the sender', { timeout: 30000 }, async t => {
    const s = await setup(t);
    async function rejects(pattern, extra, script) {
        const p = s.start(extra, script);
        assert.deepEqual(await p.stopped, [1, null]); assert.match(p.output(), pattern); p.noLeaks();
        assert.deepEqual(s.events, []); assert.deepEqual(await readdir(s.journal), []);
    }
    await jsonFile(s.args[2], { ...s.worker, target: s.f.agent.address.toLowerCase() });
    await rejects(/Ledger queue/);
    await jsonFile(join(s.dir, 'override.json'), [s.entry]);
    await jsonFile(s.args[2], { ...s.worker, peers: { registryFile: 'override.json' } });
    for (const entry of [{ ...s.entry, mycelium: false }, { ...s.entry, nodeAddress: s.f.agent.address }]) {
        await jsonFile(s.registry, [entry]); await rejects(/not designated/);
    }
    await jsonFile(s.registry, [{ ...s.entry, mycelium: 'true' }]); await rejects(/Invalid bundled/);
    await jsonFile(s.registry, [{ ...s.entry, url: 'https://other.example/v1/jobs' }]); await rejects(/origin must match/);
    await jsonFile(s.registry, [s.entry]);
    for (const change of [{ chainId: 1, ledgerContract: SEPOLIA_DEFAULTS.ledgerContract }, { ledgerContract: s.f.agent.address }]) {
        await jsonFile(s.args[0], { ...s.node, ...change }); await rejects(/Sepolia Ledger/);
    }
    await jsonFile(s.args[0], { mode: 'ipfs', allowedSigners: s.node.allowedSigners, ipfsUrl: s.node.ipfsUrl }); await rejects(/Sepolia Ledger/);
    await jsonFile(s.args[0], { ...s.node, batchLogging: { stateDirectory: s.journal, maxMessages: 2, maxWaitMs: 1000 } }); await rejects(/Batch logging/);
    await jsonFile(s.args[0], s.node);
    await chmod(s.journal, 0o755); await rejects(/0700/); await chmod(s.journal, 0o700);
    await jsonFile(s.evidence, { rpcUrl: s.node.rpcUrl, ipfsUrl: 'http://ipfs:5001' }); await rejects(/evidence JSON/);
    await writeFile(s.evidence, 'secret-marker'); await rejects(/evidence JSON/);
    await rejects(/Usage: worker/, ['--mycelium-days']);
    await rejects(/Node startup failed/, s.enabled, 'src/main.mjs');
});
