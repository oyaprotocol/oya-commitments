import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { json } from 'node:stream/consumers';
import { test } from 'node:test';
import { base58btc } from 'multiformats/bases/base58';
import { SEPOLIA_DEFAULTS } from '../src/defaults.mjs';
import { topic } from '../src/ledger-log-positions.mjs';
import { openReplicationStore } from '../src/replication/store.mjs';
import directory from '../peers/testnet-directory.json' with { type: 'json' };

const id = n => base58btc.encode(Uint8Array.of(18, 32, ...Buffer.alloc(32, n))).slice(1);
const localPeerId = id(1);

async function fixture(t) {
    const dir = mkdtempSync(join(tmpdir(), 'replica-test-'));
    const state = join(dir, 'state'), config = join(dir, 'settings.json'), path = join(state, 'replica-status.json');
    const f = { actual: localPeerId, calls: [], state, path, config };
    const server = createServer(async (req, res) => {
        res.setHeader('Content-Type', 'application/json');
        if (req.url === '/api/v0/id') {
            f.calls.push('id');
            if (f.recheck && f.calls.at(-2) === 'eth_getBlockByNumber') return f.recheck(res);
            return res.end(JSON.stringify({ ID: f.actual }));
        }
        const { id, method, params } = await json(req);
        f.calls.push(method);
        if (f.scan) return f.scan();
        const number = params[0] === 'finalized' ? f.head ?? '0x2' : params[0];
        const results = { eth_chainId: '0xaa36a7', eth_getLogs: f.logs ?? [],
            eth_getBlockByNumber: { number, hash: '0x' + '11'.repeat(32) } };
        res.end(JSON.stringify({ id, jsonrpc: '2.0', result: results[method] }));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => { server.closeAllConnections(); server.close(); rmSync(dir, { recursive: true }); });
    const ipfsUrl = `http://127.0.0.1:${server.address().port}`;
    const evidence = { ...SEPOLIA_DEFAULTS, ipfsUrl, rpcUrl: `${ipfsUrl}/private-route` };
    f.settings = { evidence, localPeerId, peerNodes: [], startBlock: 2, maxEvents: 100, maxPinnedBytes: 65536 };
    f.write = settings => writeFileSync(config, JSON.stringify(settings), { mode: 0o600 });
    f.write(f.settings);
    f.start = command => {
        const args = command === 'status' ? [state] : [config, state];
        const { promise: done, resolve } = Promise.withResolvers();
        const child = execFile(process.execPath, ['src/replication/main.mjs', command, ...args],
            { cwd: new URL('..', import.meta.url), timeout: 15000 },
            (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr }));
        return { child, done };
    };
    f.run = async (command, expected = 0) => {
        const { code, stdout, stderr } = await f.start(command).done;
        assert.doesNotMatch(stdout + stderr, /private-route|127\.0\.0\.1|settings\.json/);
        assert.equal(code, expected, stderr);
        return stdout && JSON.parse(stdout);
    };
    return f;
}

test('a different Kubo peer blocks the journal upgrade at startup and stops the next scan if it appears later', async t => {
    const f = await fixture(t);
    mkdirSync(f.state, { mode: 0o700 });
    const publishers = directory.map(entry => entry.nodeAddress);
    const scan = () => openReplicationStore(f.state, { ...f.settings, publishers, maxPinnedBytes: undefined });
    scan().close();
    f.actual = id(2);
    await f.run('once', 1);
    assert.deepEqual(f.calls, ['id']);
    scan().close();
    f.actual = localPeerId;
    assert.partialDeepStrictEqual(await f.run('once'), { scan: 'caught_up', scanned: 2, peers: { status: 'disabled' } });
    assert.throws(scan, /identity/);
    f.calls.length = 0;
    f.head = '0x403'; // One complete page after block 2, then a changed Kubo identity.
    f.recheck = res => res.end(JSON.stringify({ ID: id(2) }));
    await f.run('run', 1);
    assert.partialDeepStrictEqual(await f.run('status'), { running: false, scan: 'more', error: 'check_local_kubo' });
});

for (const stall of ['scan', 'recheck']) test(`a second writer can resume only after the first stops during a ${stall === 'scan' ? 'Ledger scan' : 'Kubo identity check'}`, async t => {
    const f = await fixture(t);
    f.write({ ...f.settings, maxPinnedBytes: 0 });
    await f.run('init', 1);
    f.write(f.settings);
    assert.deepEqual(await f.run('init'), { initialized: true });
    await f.run('init', 1);
    assert.deepEqual(f.calls, ['id', 'id', 'id']);
    if (stall === 'recheck') f.head = '0x402'; // A second page forces an identity check after block 1025.
    const reached = new Promise(resolve => { f[stall] = resolve; });
    const owner = f.start('run');
    try {
        await Promise.race([reached, owner.done.then(() => { throw new Error('Stopped before stall'); })]);
        const saved = readFileSync(f.path);
        assert.equal(statSync(f.path).mode & 0o777, 0o600);
        const calls = f.calls.slice();
        const scanned = stall === 'scan' ? null : 1025;
        assert.partialDeepStrictEqual(await f.run('status'), { running: true, scanned });
        await f.run('once', 1);
        assert.deepEqual(f.calls, [...calls, 'id']);
        assert.deepEqual(readFileSync(f.path), saved);
    } finally { owner.child.kill('SIGTERM'); }
    assert.equal((await owner.done).code, 0);
    assert.partialDeepStrictEqual(await f.run('status'), { running: false, error: null });
    f[stall] = null;
    assert.equal((await f.run('once')).scan, 'caught_up');
});

test('an existing empty volume blocks setup and restart so a missing journal is not replaced', async t => {
    const f = await fixture(t);
    mkdirSync(f.state, { mode: 0o700 });
    for (const action of ['once', 'run', 'init']) await f.run(action, 1);
    assert.deepEqual(f.calls, ['id', 'id', 'id']);
    assert.deepEqual(readdirSync(f.state), []);
});

test('the replica refuses shared settings and a status link to the settings file without contacting Kubo', async t => {
    const f = await fixture(t);
    mkdirSync(f.state, { mode: 0o700 });
    f.write({ ...f.settings, extra: true });
    await f.run('once', 1);
    f.write(f.settings);
    chmodSync(f.config, 0o644);
    await f.run('once', 1);
    chmodSync(f.config, 0o600);
    symlinkSync(f.config, f.path);
    await f.run('status', 1);
    assert.deepEqual(f.calls, []);
});

test('after the replica stops, status identifies the transaction reported at two heights', async t => {
    const f = await fixture(t);
    await f.run('init');
    const transactionHash = '0x' + 'ab'.repeat(32);
    f.head = '0x6';
    f.logs = ['0x5', '0x3'].map(blockNumber => ({
        blockNumber, blockHash: '0x' + blockNumber.slice(2).repeat(64), transactionHash,
        address: SEPOLIA_DEFAULTS.ledgerContract, topics: [topic], logIndex: '0x0',
    }));
    await f.run('once', 1);
    const stopped = await f.run('status');
    assert.partialDeepStrictEqual(stopped, { running: false, error: 'replica_stopped',
        reason: 'transaction_block_conflict', events: 0, scanned: null });
    assert.deepEqual(stopped.transactionBlockConflict, { transactionHash, firstBlock: 3, secondBlock: 5 });

    f.logs = [];
    assert.equal((await f.run('once')).scan, 'caught_up');
    assert.equal(Object.hasOwn(await f.run('status'), 'transactionBlockConflict'), false);
});
