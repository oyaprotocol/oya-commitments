import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer, get } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createWorkerHealthServer } from '../src/inbox/worker.mjs';

import { renderLatestEvents } from '../scripts/operator-view.mjs';

const cli = fileURLToPath(new URL('../scripts/operator-view.mjs', import.meta.url));

test('viewer validates arguments when the bundle path contains a symlink', async t => {
    const dir = await mkdtemp(join(tmpdir(), 'operator-view-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const linked = join(dir, 'commands');
    await symlink(fileURLToPath(new URL('../scripts/', import.meta.url)), linked);
    const result = spawnSync(process.execPath, [join(linked, 'operator-view.mjs')], { encoding: 'utf8', timeout: 5000 });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /Usage: operator-view/);
});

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

test('indexed positions can span sparse blocks without dropping older events', () => {
    const page = renderLatestEvents([1000, 1].map(block => ({ block, transactionHash: hash, logIndex: 0 })));
    assert.match(page, /<td>1000<\/td>.*<td>1<\/td>/s);
    assert.doesNotMatch(page, /scan|range/i);
});

const preload = fileURLToPath(new URL('./fixtures/operator-index-preload.mjs', import.meta.url));
const row = (block_number, index) => ({ block_number, index, address: { hash: ledger }, topics: [topic],
    transaction_hash: hash, data: 'private-index-payload' });
const page = (items, next_page_params = null) => ({ items, next_page_params });

async function ledgerView(t, initial, chainId = 1) {
    const healthReads = [];
    const health = createServer((req, res) => {
        healthReads.push(req.url);
        res.end(JSON.stringify({ mode: 'ledger', chainId, ledgerContract: ledger, nodeAddress: ledger, status: 'ready', busy: false }));
    });
    health.listen(0, '127.0.0.1');
    await once(health, 'listening');
    t.after(() => health.close());
    const dir = await mkdtemp(join(tmpdir(), 'operator-logs-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const setPage = value => writeFile(join(dir, 'index.json'), JSON.stringify(value));
    await setPage(initial);
    const record = join(dir, 'requests.jsonl');
    await writeFile(record, '');
    const origin = `http://127.0.0.1:${health.address().port}`;
    const rpcUrl = `${origin}/private-rpc`;
    await writeFile(join(dir, 'node.json'), JSON.stringify({ chainId, ledgerContract: ledger, rpcUrl }));
    const profile = join(dir, 'operator.json');
    await writeFile(profile, JSON.stringify({ version: 1, role: 'direct', nodeAddress: ledger, nodeConfig: 'node.json',
        healthUrl: `${origin}/healthz`, balanceRpc: { url: rpcUrl, authorization: 'private-authorization' } }), { mode: 0o600 });
    const child = spawn(process.execPath, ['--import', preload, cli, '--profile', profile], {
        env: { ...process.env, TEST_OPERATOR_INDEX: dir },
    });
    t.after(() => child.kill());
    const url = (await once(child.stdout, 'data', { signal: AbortSignal.timeout(5000) }))[0].toString().trim();
    return { url, healthReads, setPage, calls: async () => (await readFile(record, 'utf8')).split('\n').filter(Boolean).map(s => JSON.parse(s)),
        logs: async () => {
            const response = await fetch(`${url}logs`);
            assert.equal(response.status, 200);
            assert.equal(response.headers.get('cache-control'), 'no-store');
            const html = await response.text();
            assert.doesNotMatch(html, /private-rpc|private-authorization|private-index-payload/);
            return html;
        } };
}

test('logs refresh independently, coalesce reads, and reveal only indexed positions', async t => {
    const { calls, url, logs, healthReads } = await ledgerView(t, page([row(1000, 3), row(1000, 2), row(1, 0)], { index: 0 }));
    assert.match(await (await fetch(url)).text(), /href="\/logs".*Ledger address and event topic to Blockscout.*refreshes every 30 seconds while open/);
    assert.equal((await fetch(`${url}logs`, { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
    assert.deepEqual(await calls(), []);
    const [a, b] = await Promise.all([logs(), logs()]);
    assert.equal(a, b);
    assert.match(a, /http-equiv="refresh" content="30"/);
    assert.match(a, /Source: Blockscout index/);
    assert.match(a, /Partial result/);
    assert.match(a, /Showing 3, newest first/);
    const cells = [...a.matchAll(/<td>(\d+)<\/td><td><code>([^<]+)<\/code><\/td><td>(\d+)<\/td>/g)].map(m => m.slice(1));
    assert.deepEqual(cells, [['1000', hash, '3'], ['1000', hash, '2'], ['1', hash, '0']]);
    assert.equal(await logs(), a);
    assert.deepEqual(healthReads, ['/healthz']);
    assert.deepEqual(await calls(), [{ url: `https://eth.blockscout.com/api/v2/addresses/${ledger}/logs?topic=${topic}`,
        method: 'GET', headers: { accept: 'application/json' }, credentials: 'omit', redirect: 'error' }]);
});

test('a continuation with only non-signature matches does not claim exhaustion', async t => {
    const { logs } = await ledgerView(t, page([{ ...row(8, 1), topics: [hash, topic, null, null] }], { index: 1 }));
    const html = await logs();
    assert.match(html, /Partial result.*No matches on this page/s);
    assert.doesNotMatch(html, /No matching Ledger events returned|unavailable/);
});

test('empty, unsupported, malformed and timed-out indexes leave health usable', async t => {
    for (const [chainId, response, expected, count] of [
        [1, page([]), /No matching Ledger events returned/, 1],
        [31337, page([]), /Ledger index unavailable/, 0],
        [1, page([row(2, 0), { data: 'private-index-payload' }]), /Ledger index unavailable/, 1],
        [1, 'timeout', /Ledger index unavailable/, 1],
    ]) {
        const { url, logs, calls, healthReads } = await ledgerView(t, response, chainId);
        const html = await logs();
        assert.match(html, expected);
        assert.doesNotMatch(html, /Showing \d+|Partial result/);
        assert.deepEqual(healthReads, []);
        assert.match(await (await fetch(url)).text(), /Direct node is ready/);
        assert.equal((await calls()).length, count);
    }
});

test('one viewer recovers after cache expiry and shows the latest 32 positions', async t => {
    const { logs, calls, setPage } = await ledgerView(t, {});
    const failed = await logs();
    assert.match(failed, /Ledger index unavailable/);
    await setPage(page(Array.from({ length: 33 }, (_, i) => row(99, 32 - i))));
    assert.equal(await logs(), failed);
    assert.equal((await calls()).length, 1);
    await delay(30100);
    const recovered = await logs();
    assert.match(recovered, /Showing 32, newest first/);
    assert.doesNotMatch(recovered, /Partial result|unavailable/);
    const indexes = [...recovered.matchAll(/<\/code><\/td><td>(\d+)<\/td>/g)].map(m => Number(m[1]));
    assert.deepEqual(indexes, Array.from({ length: 32 }, (_, i) => 32 - i));
    assert.equal((await calls()).length, 2);
});
