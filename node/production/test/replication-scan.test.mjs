import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { Interface, id } from 'ethers';
import { SEPOLIA_DEFAULTS } from '../src/defaults.mjs';
import { topic } from '../src/ledger-log-positions.mjs';
import { openReplicationStore } from '../src/replication/store.mjs';

const hex = n => `0x${n.toString(16)}`;
const hash = n => id(`block ${n}`);
const evidence = { ...SEPOLIA_DEFAULTS, rpcUrl: 'https://rpc.invalid', ipfsUrl: 'http://127.0.0.1:5001' };
const publishers = ['ab', 'cd'].map(byte => `0x${byte.repeat(20)}`);
const ledger = new Interface(['event Log(address indexed node, bytes32 indexed digest, string cid)']);
function entry(block, index, cid = 'same', tx = id(`transaction ${block} ${index}`)) {
    return { ...ledger.encodeEventLog('Log', [publishers[index % 2], id(cid), cid]),
        address: evidence.ledgerContract, blockNumber: hex(block), blockHash: hash(block),
        logIndex: hex(index), transactionHash: tx, removed: false };
}
const limit = { error: { code: -32005, message: 'limit exceeded' } };
const oversized = (status = 200) => new Response(' '.repeat(131073), { status });

function fixture(t, head = 6) {
    const directory = mkdtempSync(join(tmpdir(), 'replica-'));
    const path = join(directory, 'replica.sqlite');
    const settings = { startBlock: 3, evidence, maxEvents: 100, publishers, localPeerId: 'TestPeer' };
    const chain = { head, chainId: evidence.chainId, ranges: [], unexpected: [], logs: () => ({ result: [] }),
        header: n => ({ number: hex(n), hash: hash(n) }) };
    t.mock.method(globalThis, 'fetch', async (url, options) => {
        const { id, method, params } = JSON.parse(options.body ?? '{}');
        const reply = ({ httpStatus = 200, ...data }) => Response.json({ jsonrpc: '2.0', id, ...data }, { status: httpStatus });
        if (url === evidence.rpcUrl + '/' && options.redirect === 'error') {
            if (method === 'eth_chainId') return reply({ result: hex(chain.chainId) });
            if (method === 'eth_getBlockByNumber' && params[1] === false) {
                const tag = params[0];
                return reply({ result: chain.header(tag === 'finalized' ? chain.head : Number(tag), tag) });
            }
            const query = params[0];
            if (method === 'eth_getLogs' && query.address === evidence.ledgerContract.toLowerCase() &&
                query.topics.length === 1 && query.topics[0] === topic) {
                const range = [Number(query.fromBlock), Number(query.toBlock)];
                chain.ranges.push(range);
                const result = chain.logs(...range);
                return result instanceof Response ? result : reply(result);
            }
        }
        chain.unexpected.push(method);
        throw new Error('Unexpected request');
    });
    const open = (overrides, options) => openReplicationStore(directory, { ...settings, ...overrides }, options);
    let store;
    function restart(overrides) {
        store?.close();
        store = undefined;
        store = open(overrides);
        return store;
    }
    t.after(() => {
        store?.close();
        rmSync(directory, { recursive: true, force: true });
        assert.deepEqual(chain.unexpected, [], 'no receipts, content requests or other calls');
    });
    return { chain, open, restart, directory, path };
}

test('switching to the home peer or narrowing publisher policy leaves replica work intact', async t => {
    const { chain, restart } = fixture(t);
    chain.logs = () => ({ result: [entry(3, 1, 'pending')] });
    const replica = { localPeerId: 'HostedPeer' };
    const first = restart(replica);
    await first.scan();
    const pending = first.pendingBatch();
    assert.equal(pending.length, 1);
    assert.throws(() => restart({ localPeerId: 'HomePeer' }), /Replica identity mismatch/);
    assert.throws(() => restart({ ...replica, publishers: publishers.slice(1) }), /Replica identity mismatch/);
    const resumed = restart(replica);
    assert.deepEqual(resumed.pendingBatch(), pending);
    assert.equal(resumed.progress().nextBlock, 7);
});

test('two different messages survive restart without a receipt or fetch; empty pages also advance', async t => {
    const { chain, restart } = fixture(t, 1030);
    chain.logs = () => ({ result: [entry(7, 3, 'second'), entry(3, 1, 'first')] });
    const first = restart();
    assert.equal((await first.scan()).status, 'more');
    const store = restart({ publishers: publishers.toReversed() });
    assert.deepEqual(store.progress(), { nextBlock: 1027, lastHash: hash(1026), finalized: 1030, finalizedHash: hash(1030), events: 2 });
    assert.deepEqual(store.pendingBatch().map(row => ({ ...row })), [[3, 1], [7, 3]].map(([block, logIndex]) => ({
        block, blockHash: hash(block), logIndex, transactionHash: entry(block, logIndex).transactionHash,
    })));
    chain.logs = () => ({ result: [] });
    assert.equal((await store.scan()).status, 'caught_up');
    assert.equal((await restart().scan()).nextBlock, 1031);
    assert.deepEqual(chain.ranges, [[3, 1026], [1027, 1030]]);
});

for (const size of [33, 40]) test(`records all ${size} positions for one CID even in one transaction`, async t => {
    const { chain, open, path } = fixture(t, 3);
    chain.logs = () => ({ result: Array.from({ length: size }, (_, i) => entry(3, i, 'same', id('tx'))) });
    const store = open();
    assert.equal((await store.scan()).events, size);
    assert.equal(store.pendingBatch().length, 32); // Transfer batch, not a scan limit.
    store.close();
    const db = new DatabaseSync(path, { readOnly: true });
    try {
        const rows = db.prepare("SELECT logIndex FROM events WHERE state = 'pending' ORDER BY logIndex").all();
        assert.deepEqual(rows.map(row => row.logIndex), Array.from({ length: size }, (_, i) => i));
    } finally { db.close(); }
});

test('splits explicit limits and streamed overflows in order, stopping at an unreadable block', async t => {
    const { chain, restart } = fixture(t);
    chain.logs = (from, to) => {
        if (to <= 4) return { result: [entry(4, 0)] };
        if (from === 3) return limit;
        if (to === 6) return oversized();
        return { result: [entry(5, 1)] };
    };
    const result = await restart().scan();
    assert.equal(result.reason, 'block_limit');
    assert.deepEqual(chain.ranges, [[3, 6], [3, 4], [5, 6], [5, 5], [6, 6]]);
    assert.equal(result.nextBlock, 6);
    assert.equal(result.events, 2);
    chain.logs = () => ({ result: [entry(6, 0)] });
    assert.equal((await restart().scan()).events, 3);
    assert.deepEqual(chain.ranges.at(-1), [6, 6]);
});

test('a range-only provider cannot amplify indefinitely or skip an interval', async t => {
    const { chain, restart } = fixture(t, 100);
    chain.logs = (from, to) => from === to ? { result: [entry(from, 0)] } :
        { error: { code: -32602, message: 'block range too wide' } };
    const result = await restart().scan();
    assert.equal(result.status, 'more');
    assert.equal(chain.ranges.length, 32);
    assert.ok(result.events > 0);
    assert.equal(result.nextBlock, 3 + result.events);
});

test('malformed, conflicting and rate-limited responses pause without splitting or advancing', async t => {
    const { chain, restart } = fixture(t);
    const store = restart();
    for (const bad of [entry(4, 0, 'another'), entry(7, 0), { ...entry(3, 0), blockHash: '0x1' },
        { ...entry(4, 1), blockHash: hash(5) }, { ...entry(6, 1), blockHash: hash(7) }, { ...entry(5, 1), removed: true }]) {
        chain.logs = () => ({ result: [entry(4, 0), bad] });
        assert.equal((await store.scan()).status, 'paused');
    }
    for (const bad of [{ id: 0, ...limit }, { ...limit, result: [] }, { error: { code: -32005, message: 'rate limit' } }]) {
        chain.logs = () => bad;
        assert.equal((await store.scan()).status, 'paused');
    }
    assert.equal(chain.ranges.length, 9);
    chain.ranges.length = 0;
    chain.logs = () => ({ error: { code: -32005, message: 'project ID request rate exceeded' } });
    assert.equal((await store.scan()).status, 'paused');
    assert.equal(chain.ranges.length, 1);
    assert.equal(store.progress().nextBlock, 3);
    assert.equal(store.progress().events, 0);
});

test('checks the chain, finalized tag, page end twice and the prior checkpoint on reopen', async t => {
    const { chain, restart } = fixture(t, 2000);
    const store = restart();
    chain.chainId = 1;
    assert.equal((await store.scan()).reason, 'wrong_chain');
    chain.chainId = evidence.chainId;
    const header = chain.header;
    chain.header = () => null;
    assert.equal((await store.scan()).reason, 'finality_unavailable');
    assert.deepEqual(chain.ranges, []);
    chain.header = n => n === 1026 && chain.ranges.length ? headerWithDifferentHash(n) : header(n);
    function headerWithDifferentHash(n) { return { ...header(n), hash: hash(n + 1) }; }
    assert.equal((await store.scan()).reason, 'hash_conflict');
    assert.equal(store.progress().nextBlock, 3);
    chain.header = header;
    assert.equal((await store.scan()).nextBlock, 1027);
    chain.head--;
    assert.equal((await restart().scan()).reason, 'finality_retreat');
    chain.head += 2;
    chain.header = n => n === 1026 ? headerWithDifferentHash(n) : header(n);
    assert.equal((await restart().scan()).reason, 'hash_conflict');
    assert.equal(chain.ranges.length, 2);
});

test('rolls back inserts if advancing the cursor fails; retries the entire page once capacity permits', async t => {
    const { chain, open, path } = fixture(t);
    chain.logs = () => ({ result: [entry(3, 0), entry(5, 1)] });
    const small = open({ maxEvents: 1 });
    assert.equal((await small.scan()).reason, 'event_limit');
    small.close();
    function change(sql) {
        const db = new DatabaseSync(path);
        try { db.exec(sql); } finally { db.close(); }
    }
    change(`CREATE TRIGGER interrupt BEFORE UPDATE OF nextBlock ON cursor BEGIN SELECT RAISE(ABORT, 'stop'); END`);
    const interrupted = open();
    assert.equal((await interrupted.scan()).reason, 'journal_error');
    interrupted.close();
    change('DROP TRIGGER interrupt');
    const resumed = open();
    assert.equal(resumed.progress().events, 0);
    assert.equal(resumed.progress().nextBlock, 3);
    assert.equal((await resumed.scan()).events, 2);
    resumed.close();
    change('UPDATE events SET transactionHash = (SELECT transactionHash FROM events WHERE block = 3) WHERE block = 5');
    assert.throws(() => open({ maxPinnedBytes: 1 }), /Conflicting replica transaction blocks/);
});

test('a repeated transaction/log key rolls back the whole later page', async t => {
    const { chain, restart } = fixture(t, 3);
    chain.logs = () => ({ result: [entry(3, 1)] });
    const store = restart();
    assert.equal((await store.scan()).events, 1);
    chain.head = 4;
    chain.logs = () => ({ result: [entry(4, 0), entry(4, 1, 'same', entry(3, 1).transactionHash)] });
    assert.equal((await store.scan()).status, 'paused');
    assert.equal(store.progress().nextBlock, 4);
    assert.equal(store.progress().events, 1);
});

test('a transaction at two heights stops the scan even when the page cannot fit', async t => {
    const { chain, restart } = fixture(t, 3);
    const saved = id('two logs'), fresh = id('new transaction');
    chain.logs = () => ({ result: [entry(3, 1, 'first', saved), entry(3, 2, 'second', saved)] });
    assert.equal((await restart().scan()).events, 2);
    chain.head = 5;
    const conflict = { status: 'paused', reason: 'transaction_block_conflict', nextBlock: 4, events: 2 };
    for (const tx of [saved, fresh]) {
        chain.logs = () => ({ result: [entry(4, 0, 'new', fresh), entry(5, 3, 'third', tx)] });
        const transactionBlockConflict = { transactionHash: tx, firstBlock: tx === saved ? 3 : 4, secondBlock: 5 };
        for (const settings of [{ maxEvents: 3 }, {}]) {
            assert.partialDeepStrictEqual(await restart(settings).scan(), { ...conflict, transactionBlockConflict });
        }
    }
    chain.logs = () => ({ result: [entry(4, 0)] });
    assert.equal((await restart().scan()).events, 3);
});

test('only one writer and one identity per private journal; refuse missing state', async t => {
    const { open, path, directory } = fixture(t);
    chmodSync(directory, 0o755);
    assert.throws(() => open(), /0700/);
    chmodSync(directory, 0o700);
    const store = open();
    assert.equal(statSync(path).mode & 0o777, 0o600);
    assert.throws(() => open(), /locked/);
    store.close();
    for (const change of [{ startBlock: 4 }, { localPeerId: 'OtherPeer' }, { publishers: publishers.slice(1) },
        { evidence: { ...evidence, chainId: 1 } }, { evidence: { ...evidence, ledgerContract: publishers[0] } }]) {
        assert.throws(() => open(change), /identity|settings/);
    }
    chmodSync(path, 0o644);
    assert.throws(() => open(), /private/);
    rmSync(path);
    writeFileSync(path, '', { mode: 0o600 });
    assert.throws(() => open(), /cursor/); // Never reset an unknown database.
    rmSync(path);
    assert.throws(() => open({}, { create: false }), /ENOENT/);
    writeFileSync(join(directory, 'status'), 'old');
    assert.throws(() => open(), /ENOENT/);
});

test('cancellation stops before a commit and a second caller cannot race a scan', async t => {
    const { chain, restart } = fixture(t);
    const store = restart();
    const controller = new AbortController();
    chain.logs = () => {
        controller.abort();
        return { result: [entry(3, 0)] };
    };
    const scan = store.scan(controller.signal);
    await assert.rejects(store.scan(), /already running/);
    assert.equal((await scan).status, 'paused');
    assert.equal(store.progress().events, 0);
    assert.equal(store.progress().nextBlock, 3);
});

test('rechecks the old finalized anchor when a new head is reported during backfill', async t => {
    const { chain, restart } = fixture(t, 3000);
    assert.equal((await restart().scan()).status, 'more');
    chain.head++;
    const original = chain.header;
    chain.header = n => n === 3000 ? { number: hex(n), hash: hash(3001) } : original(n);
    const result = await restart().scan();
    assert.equal(result.reason, 'hash_conflict');
    assert.equal(result.finalized, 3000);
    assert.equal(result.nextBlock, 1027);
});

for (const [problem, reply] of [
    ['an oversized HTTP 400 error', () => oversized(400)],
    ['an oversized HTTP 202 response', () => oversized(202)],
    ['a range error on HTTP 202', () => ({ ...limit, httpStatus: 202 })],
]) {
    test(`the replica retries the same range after ${problem} instead of splitting it`, async t => {
        const { chain, restart } = fixture(t);
        chain.logs = reply;
        const result = await restart().scan();
        assert.deepEqual(chain.ranges, [[3, 6]]);
        assert.equal(result.reason, 'discovery_failed');
        assert.equal(result.nextBlock, 3);

        chain.logs = () => ({ result: [entry(3, 0)] });
        const resumed = await restart().scan();
        assert.equal(resumed.status, 'caught_up');
        assert.equal(resumed.events, 1);
        assert.deepEqual(chain.ranges, [[3, 6], [3, 6]]);
    });
}

test('splits a provider range error on HTTP 400 but never accepts a result from an error response', async t => {
    const { chain, restart } = fixture(t, 4);
    chain.logs = (from, to) => from === to ? { result: [] } : { ...limit, httpStatus: 400 };
    const result = await restart().scan();
    assert.equal(result.status, 'caught_up');
    assert.deepEqual(chain.ranges, [[3, 4], [3, 3], [4, 4]]);
    chain.head++;
    for (const httpStatus of [400, 206, 429]) {
        chain.logs = () => ({ httpStatus, result: [] });
        assert.equal((await restart().scan()).status, 'paused');
    }
});
