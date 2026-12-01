import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, get } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createWorkerHealthServer } from '../src/inbox/worker.mjs';

const cli = fileURLToPath(new URL('../scripts/operator-view.mjs', import.meta.url));

test('refuses missing or invalid profiles before listening', () => {
    for (const args of [[], ['--profile', 'absent-private-profile']]) {
        const result = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', timeout: 5000 });
        assert.equal(result.status, 2);
        assert.equal(result.stdout, '');
        assert.doesNotMatch(result.stderr, /absent-private-profile/);
    }
});

test('page refresh follows a real worker health handler from retrying to idle', { timeout: 20000 }, async t => {
    const dir = await mkdtemp(join(tmpdir(), 'operator-view-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const config = { mode: 'ipfs', operationTimeoutMs: 1000 };
    const state = { status: 'retrying', extra: '<private-sentinel>' };
    const target = 'local-worker';
    const health = createWorkerHealthServer({ config, target, state });
    let reads = 0;
    health.on('request', () => reads++);
    health.listen(0, '127.0.0.1');
    await once(health, 'listening');
    t.after(() => health.close());
    const profile = join(dir, 'operator.json');
    await writeFile(join(dir, 'node.json'), JSON.stringify(config));
    await writeFile(join(dir, 'worker.json'), JSON.stringify({ target }));
    await writeFile(profile, JSON.stringify({ version: 1, role: 'worker', nodeConfig: 'node.json', workerConfig: 'worker.json',
        healthUrl: `http://127.0.0.1:${health.address().port}/healthz` }), { mode: 0o600 });
    const child = spawn(process.execPath, [cli, '--profile', profile], { stdio: ['ignore', 'pipe', 'pipe'] });
    t.after(() => child.kill());
    const [line] = await once(child.stdout, 'data');
    const url = line.toString().trim();
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
    assert.equal((await fetch(url, { method: 'POST' })).status, 405);
    assert.equal((await fetch(`${url}other`)).status, 404);
    const [foreign] = await once(get(url, { headers: { Host: 'other.invalid' } }), 'response');
    foreign.resume();
    assert.equal(foreign.statusCode, 403);
    assert.match(await (await fetch(`${url}logs`)).text(), /Not applicable: this node uses IPFS only/);
    assert.equal(reads, 0);
    const [a, b] = await Promise.all([fetch(url), fetch(url)]);
    assert.equal(a.headers.get('cache-control'), 'no-store');
    const page = await a.text();
    assert.equal(page, await b.text());
    assert.equal(reads, 1);
    assert.match(page, /http-equiv="refresh" content="5"/);
    assert.match(page, /Worker is retrying/);
    assert.match(page, /<table><tbody>/);
    assert.match(page, /Inbox queue \(target\)<\/th><td>local-worker<\/td>/);
    for (const label of ['Reachable', 'Identity matches']) {
        assert.ok(page.includes(`${label}</th><td><span aria-hidden="true">✅</span> Yes</td>`));
    }
    assert.ok(page.includes('Healthy</th><td>No</td>'));
    assert.doesNotMatch(page, /private-sentinel|healthz|operator\.json/);
    Object.assign(state, { status: 'idle', lastPollAt: new Date().toISOString() });
    await delay(5100);
    const idle = await (await fetch(url)).text();
    assert.match(idle, /Worker is polling and idle/);
    assert.ok(idle.includes('Healthy</th><td><span aria-hidden="true">✅</span> Yes</td>'));
    assert.equal(reads, 2);
});

const ledger = `0x${'12'.repeat(20)}`;
const hash = `0x${'ab'.repeat(32)}`;
const topic = '0xce2d845fcf02211a951a2153c1ddf64ec48ef6d54644ea188101f10018b871dc';

async function ledgerView(t, results, configure = url => ({ rpcUrl: url }), profileFields = () => ({})) {
    const calls = [], headers = [];
    const rpc = createServer(async (req, res) => {
        let data = '';
        for await (const chunk of req) data += chunk;
        const { id, method, params } = JSON.parse(data);
        calls.push({ method, params });
        headers.push(req.headers.authorization);
        if (results[method] === 'stall') return;
        res.end(JSON.stringify({ jsonrpc: '2.0', id, result: results[method] }));
    });
    rpc.listen(0, '127.0.0.1');
    await once(rpc, 'listening');
    t.after(() => { rpc.closeAllConnections(); rpc.close(); });
    const dir = await mkdtemp(join(tmpdir(), 'operator-logs-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const rpcUrl = `http://127.0.0.1:${rpc.address().port}/private-rpc`;
    await writeFile(join(dir, 'node.json'), JSON.stringify({ chainId: 1, ledgerContract: ledger, ...configure(rpcUrl) }));
    const profile = join(dir, 'operator.json');
    await writeFile(profile, JSON.stringify({ version: 1, role: 'direct', nodeAddress: ledger, nodeConfig: 'node.json',
        healthUrl: 'http://127.0.0.1:1/healthz', ...profileFields(rpcUrl) }), { mode: 0o600 });
    const child = spawn(process.execPath, [cli, '--profile', profile]);
    t.after(() => child.kill());
    const url = (await once(child.stdout, 'data', { signal: AbortSignal.timeout(5000) }))[0].toString().trim();
    return { url, calls, headers, logs: async () => (await fetch(`${url}logs`)).text() };
}

test('manual page shares one bounded scan, with distinct positions for one transaction', async t => {
    const event = { address: ledger, topics: [topic], blockNumber: '0x63', transactionHash: hash };
    const { calls, url, logs } = await ledgerView(t, { eth_chainId: '0x1', eth_blockNumber: '0x64',
        eth_getLogs: ['0x3', '0x2'].map(logIndex => ({ ...event, logIndex })) });
    assert.match(await (await fetch(url)).text(), /href="\/logs"/);
    assert.equal((await fetch(`${url}logs`, { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
    assert.deepEqual(calls, []);
    const [a, b] = await Promise.all([logs(), logs()]);
    assert.equal(a, b);
    assert.match(a, /Blocks 89–100/);
    for (const index of [2, 3]) assert.ok(a.includes(`<td>99</td><td><code>${hash}</code></td><td>${index}</td>`));
    assert.doesNotMatch(a, /private-rpc|http-equiv="refresh"/);
    assert.equal(await logs(), a);
    assert.deepEqual(calls, [{ method: 'eth_chainId', params: [] }, { method: 'eth_blockNumber', params: [] },
        { method: 'eth_getLogs', params: [{ fromBlock: '0x59', toBlock: '0x64', address: ledger, topics: [topic] }] }]);
});

test('missing RPC configuration leaves the health page usable', async t => {
    const { url, calls, logs } = await ledgerView(t, {}, () => ({}));
    assert.match(await logs(), /RPC unavailable/);
    assert.match(await (await fetch(url)).text(), /Local node health/);
    assert.deepEqual(calls, []);
});

test('empty at genesis differs from wrong chain, malformed logs and timeout', async t => {
    for (const [chain, result, expected, cost] of [
        ['0x1', [], /Blocks 0–0.*No matching Ledger logs/s, 3], ['0x2', [], /Wrong chain/, 1],
        ['0x1', [{ data: 'private-rpc' }], /Logs unknown/, 3], ['stall', [], /RPC timed out/, 1],
    ]) {
        const { calls, logs } = await ledgerView(t, { eth_chainId: chain, eth_blockNumber: '0x0', eth_getLogs: result });
        const page = await logs();
        assert.match(page, expected);
        assert.doesNotMatch(page, /private-rpc/);
        assert.equal(calls.length, cost);
    }
});

// Keep the same viewer running: transient failures expire just like successful reads.
test('reload after the cache expires recovers and bounds a crowded block', async t => {
    const results = { eth_chainId: '0x2', eth_blockNumber: '0x1', eth_getLogs: [] };
    const { logs, calls } = await ledgerView(t, results);
    assert.match(await logs(), /Wrong chain/);
    results.eth_chainId = '0x1';
    results.eth_getLogs = Array.from({ length: 33 }, (_, i) => ({ address: ledger, topics: [topic],
        blockNumber: '0x1', transactionHash: hash, logIndex: `0x${i.toString(16)}` }));
    assert.match(await logs(), /Wrong chain/);
    assert.equal(calls.length, 1);
    await delay(30100);
    const recovered = await logs();
    assert.match(recovered, /latest 32 of 33 matching logs/);
    assert.equal((recovered.match(/<td><code>/g) ?? []).length, 32);
    assert.ok(!recovered.includes(`<code>${hash}</code></td><td>0</td>`));
    assert.equal(calls.length, 4);
});

test('read authorization stays private and is sent only to the selected endpoint', async t => {
    for (const suffix of ['', '/other']) {
        const { logs, headers } = await ledgerView(t, { eth_chainId: '0x1', eth_blockNumber: '0x0', eth_getLogs: [] },
            url => ({ rpcUrl: url }), url => ({ balanceRpc: { url: url + suffix, authorization: 'fixture-only' } }));
        const page = await logs();
        assert.match(page, suffix ? /RPC unavailable/ : /No matching Ledger logs/);
        assert.doesNotMatch(page, /fixture-only|private-rpc/);
        assert.deepEqual(headers, suffix ? [] : Array(3).fill('fixture-only'));
    }
});
