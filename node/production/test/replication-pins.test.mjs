import assert from 'node:assert/strict';
import test from 'node:test';
import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { openReplicationStore } from '../src/replication/store.mjs';
import { Interface, Wallet, id, toQuantity } from 'ethers';
import { SEPOLIA_DEFAULTS } from '../src/defaults.mjs';
import { receiptBlockCid } from '../src/retrieval-attestation.mjs';
import { createReplica } from '../src/replication/replicate.mjs';
import { verifyLedgerSnapshot } from '../src/ledger-evidence.mjs';

const abi = new Interface(['event Log(address indexed node, bytes32 indexed cidKeccak256Hash, string cid)']);
const publisher = '0x' + '11'.repeat(20), other = '0x' + '22'.repeat(20);
const localPeerId = 'FixtureB';
const position = { transactionHash: id('transaction'), logIndex: 7, block: 2, blockHash: id('block') };
const evidence = { ...SEPOLIA_DEFAULTS, rpcUrl: 'http://127.0.0.1/rpc', ipfsUrl: 'http://127.0.0.1:5001' };
const author = Wallet.createRandom();
const text = 'Keep this message';
const message = { text, signer: author.address, signature: await author.signMessage(text) };
const bytes = Buffer.from(JSON.stringify(message));
const cid = receiptBlockCid(bytes);

function fixture(t) {
    const { transactionHash, blockHash } = position;
    const location = { transactionHash, blockHash, blockNumber: '0x2', transactionIndex: '0x0' };
    const block = { hash: blockHash, number: '0x2', timestamp: '0x1', transactions: [transactionHash] };
    const replica = () => createReplica({ evidence, localPeerId, publishers: [publisher], directory: tmpdir() });
    const state = { block, publisher, cid, bytes, calls: [], reservations: new Map(), replica,
        peer: localPeerId, stat: { RepoSize: 1000, StorageMax: 1000000 } };
    state.reserve = (key, size) => {
        state.calls.push('reserve');
        state.reservations.set(key, size);
        return true;
    };
    const missing = Message => Response.json({ Code: 0, Type: 'error', Message }, { status: 500 });
    t.mock.method(globalThis, 'fetch', async (url, options) => {
        if (url === evidence.rpcUrl) {
            const request = JSON.parse(options.body);
            const log = { ...location, address: evidence.ledgerContract, removed: false, logIndex: '0x7',
                ...abi.encodeEventLog(abi.getEvent('Log'), [state.publisher, id(state.cid), state.cid]) };
            const receipt = { ...location, from: other, to: other, contractAddress: null, status: '0x1',
                gasUsed: '0x8000', cumulativeGasUsed: '0x8000', logsBloom: '0x' + '00'.repeat(256), logs: [log] };
            const results = { eth_chainId: toQuantity(evidence.chainId), eth_getTransactionReceipt: receipt,
                eth_getBlockByNumber: state.block, eth_getLogs: [log] };
            return Response.json({ jsonrpc: '2.0', id: request.id, result: results[request.method] });
        }
        const route = url.slice(evidence.ipfsUrl.length + '/api/v0/'.length);
        state.calls.push(route);
        if (route === state.pending) return new Response('pending', { status: 202 });
        if (route === state.switchAt) state.peer = 'OtherPeer';
        if (options.redirect !== 'error' || options.method !== 'POST' || options.signal.aborted) throw new Error();
        if (route === state.disconnectAt) state.peer = null;
        if (route === 'id' && state.peer === null) return new Response(null, { status: 503 });
        if (route === 'id') return Response.json({ ID: state.peer });
        if (route === 'repo/stat?size-only=true') return Response.json(state.stat);
        if (route === `cat?arg=${state.cid}`) return new Response(state.bytes);
        if (route === `pin/ls?arg=${cid}&offline=true`) {
            if (state.lsError) return missing(state.lsError);
            return state.pin ? Response.json({ Keys: { [cid]: { Type: state.pin } } }) : missing(`path '${cid}' is not pinned`);
        }
        if (route === `pin/add?arg=${cid}&offline=true`) {
            state.pin = 'recursive';
            if (state.lost) throw new Error('lost reply');
            return Response.json({ Pins: [state.reply ?? cid] });
        }
        if (route === `block/get?arg=${cid}&offline=true`) {
            if (state.absent) return missing(`block was not found locally (offline): ipld: could not find ${cid}`);
            return new Response(state.offline ?? state.bytes);
        }
        throw new Error('unexpected request');
    });
    return state;
}

test('retry first setup in the same directory after correcting the replica budget', t => {
    const directory = mkdtempSync(join(tmpdir(), 'replica-budget-'));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const config = { evidence, localPeerId, publishers: [publisher], startBlock: 2, maxEvents: 10 };
    assert.throws(() => openReplicationStore(directory, { ...config, maxPinnedBytes: 0 }), /Invalid replica budget/);
    openReplicationStore(directory, { ...config, maxPinnedBytes: bytes.length }).close();
});

test('recover a lost pin reply after upgrade and distinguish a missing pin from a missing Ledger block', async t => {
    const f = fixture(t);
    const directory = mkdtempSync(join(tmpdir(), 'replica-upgrade-'));
    const config = { evidence, localPeerId, publishers: [publisher], startBlock: 2, maxEvents: 10 };
    const withBudget = { ...config, maxPinnedBytes: bytes.length };
    let store = openReplicationStore(directory, config);
    t.after(() => {
        store?.close();
        rmSync(directory, { recursive: true });
    });
    const initial = await store.scan();
    assert.equal(initial.status, 'caught_up', initial.reason);
    assert.deepEqual(store.pendingBatch().map(row => ({ ...row })), [position]);
    store.close();
    store = null;
    assert.throws(() => openReplicationStore(directory, { ...withBudget, maxPinnedBytes: 0 }), /budget/);
    store = openReplicationStore(directory, config);
    assert.equal(store.progress().nextBlock, 3);
    store.close();
    store = openReplicationStore(directory, withBudget);
    f.lost = true;
    assert.equal((await store.processOne()).status, 'pin_pending');
    assert.equal(writes(f).length, 1);
    store.close();
    store = null;
    assert.throws(() => openReplicationStore(directory, config), /identity/);
    assert.throws(() => openReplicationStore(directory, { ...withBudget, localPeerId: 'HomePeer' }), /identity/);
    let now = Date.now() + 30_000;
    t.mock.method(Date, 'now', () => now);
    store = openReplicationStore(directory, withBudget);
    f.calls.length = 0;
    assert.equal((await store.processOne()).status, 'pinned');
    assert.deepEqual(f.calls, ['id', `pin/ls?arg=${cid}&offline=true`, `block/get?arg=${cid}&offline=true`, 'id']);
    assert.equal(store.retentionStatus().reservedBytes, bytes.length);
    assert.equal(store.progress().nextBlock, 3);

    now += 86_400_000;
    f.pin = null;
    f.block = null;
    assert.equal((await store.processOne()).reason, 'ledger_block_missing');
    assert.equal(store.retentionStatus().oldest.missing, 'pin_missing');
});

test('a changed receipt leaves the missing pin open for repair without fetching a different message', async t => {
    const f = fixture(t);
    const directory = mkdtempSync(join(tmpdir(), 'replica-repair-'));
    const config = { evidence, localPeerId, publishers: [publisher], startBlock: 2, maxEvents: 10, maxPinnedBytes: bytes.length };
    let now = Date.now();
    t.mock.method(Date, 'now', () => now);
    let store = openReplicationStore(directory, config);
    t.after(() => {
        store.close();
        rmSync(directory, { recursive: true });
    });
    await store.scan();
    assert.equal((await store.processOne()).status, 'pinned');

    // The daily audit finds the pin missing. The same log now names a different CID.
    now += 86_400_000;
    f.pin = null;
    f.cid = receiptBlockCid(Buffer.from('another message'));
    f.calls.length = 0;
    assert.equal((await store.processOne()).reason, 'cid_identity');
    assert.equal(f.calls.some(route => route.startsWith('cat?')), false);
    assert.equal(writes(f).length, 0);

    store.close();
    store = openReplicationStore(directory, config, { create: false });
    assert.partialDeepStrictEqual(store.retentionStatus(), {
        reservedBytes: bytes.length, counts: { pin_pending: 1 }, oldestMissing: { missing: 'pin_missing' },
    });
    f.cid = cid;
    now += 30_000;
    assert.equal((await store.processOne()).status, 'pinned');
    assert.equal(store.retentionStatus().missing, 0);
    assert.equal(store.retentionStatus().reservedBytes, bytes.length);
});

test('a changed receipt after a storage wait retries without reserving the replacement CID', async t => {
    const f = fixture(t);
    const directory = mkdtempSync(join(tmpdir(), 'replica-capacity-'));
    const config = { evidence, localPeerId, publishers: [publisher], startBlock: 2, maxEvents: 10, maxPinnedBytes: bytes.length };
    let now = Date.now();
    t.mock.method(Date, 'now', () => now);
    let store = openReplicationStore(directory, { ...config, maxPinnedBytes: bytes.length - 1 });
    t.after(() => {
        store.close();
        rmSync(directory, { recursive: true });
    });
    await store.scan();
    assert.equal((await store.processOne()).status, 'capacity');
    store.close();

    // There is now room for the message, but the receipt no longer agrees.
    store = openReplicationStore(directory, config, { create: false });
    f.cid = receiptBlockCid(Buffer.from('another message'));
    f.calls.length = 0;
    assert.equal((await store.processOne()).reason, 'cid_identity');
    assert.deepEqual(f.calls, []);
    store.close();

    store = openReplicationStore(directory, config, { create: false });
    assert.partialDeepStrictEqual(store.retentionStatus(), { reservedBytes: 0, counts: { retry: 1 }, missing: 0 });
    f.cid = cid;
    now += 30_000;
    assert.equal((await store.processOne()).status, 'pinned');
    assert.equal(store.retentionStatus().reservedBytes, bytes.length);
});

test('two publishers at one height require a distinct pre-fetch decision', async t => {
    const f = fixture(t);
    for (const node of [publisher, other]) {
        f.publisher = node;
        const { transactionHash, logIndex } = position;
        const { report } = await verifyLedgerSnapshot({ transactionHash, logIndex }, evidence, {
            shouldFetchContent: (_cid, _height, event) => event?.nodeAddress === publisher,
        });
        assert.equal(report.status, node === publisher ? 'verified' : 'partial', report.reason);
    }
    assert.equal(f.calls.length, 1);
});

const writes = f => f.calls.filter(route => route.startsWith('pin/add'));

test('position, registry and raw codec gate even the first Kubo call', async t => {
    const f = fixture(t), { copy } = f.replica();
    for (const change of [{ blockHash: id('elsewhere') }, { block: 1 }]) {
        assert.equal((await copy({ ...position, ...change }, f.reserve)).reason, 'position_mismatch');
    }
    f.block.transactions = [id('elsewhere')];
    assert.equal((await copy(position, f.reserve)).status, 'retry');
    f.block.transactions = [position.transactionHash];
    f.publisher = other;
    assert.equal((await copy(position, f.reserve)).reason, 'unregistered');
    f.publisher = publisher;
    f.cid = cid.replace(/^bafkrei/, 'bafybei');
    assert.equal((await copy(position, f.reserve)).reason, 'unsupported_codec');
    f.cid = 'invalid';
    assert.deepEqual(await copy(position, f.reserve), { status: 'retry', reason: 'malformed_claim' });
    assert.deepEqual(f.calls, []);
});

test('only a canonical signed message matching its CID may reach the reservation', async t => {
    const f = fixture(t), { copy } = f.replica();
    for (const [body, reason] of [
        [JSON.stringify({ ...message, text: 'different' }), 'invalid_signed_message'],
        [JSON.stringify(message, null, 2), 'publication_encoding'],
        [JSON.stringify({ ...message, extra: true }), 'invalid_signed_message'],
        [cid, 'batch'], [Buffer.alloc(131073), 'oversize'],
    ]) {
        f.bytes = Buffer.from(body);
        f.cid = receiptBlockCid(f.bytes);
        assert.equal((await copy(position, f.reserve)).reason, reason);
    }
    f.cid = cid;
    f.bytes = Buffer.from('truncated');
    assert.deepEqual(await copy(position, f.reserve), { status: 'conflict', cid });
    assert.equal(f.reservations.size, 0);
    assert.deepEqual(writes(f), []);
});

test('check the local identity and disk headroom before a download', async t => {
    const f = fixture(t), { copy } = f.replica();
    assert.throws(() => createReplica({ evidence: { ...evidence, ipfsUrl: 'https://remote.invalid' },
        localPeerId, publishers: [publisher] }));
    f.peer = 'other';
    assert.equal((await copy(position, f.reserve)).reason, 'identity_mismatch');
    f.peer = localPeerId;
    f.stat.StorageMax = 1001;
    assert.equal((await copy(position, f.reserve)).reason, 'low_space');
    delete f.stat.RepoSize;
    assert.equal((await copy(position, f.reserve)).reason, 'capacity_unknown');
    assert.ok(f.calls.every(route => ['id', 'repo/stat?size-only=true'].includes(route)));
});

test('if another Kubo reports its storage limit, the replica stops before downloading', async t => {
    const f = fixture(t), { copy } = f.replica();
    f.switchAt = 'repo/stat?size-only=true';
    for (const limit of [1000000, 1001]) {
        f.peer = localPeerId;
        f.stat.StorageMax = limit;
        assert.deepEqual(await copy(position, f.reserve), { status: 'retry', reason: 'identity_mismatch' });
    }
    assert.ok(!f.calls.includes(`cat?arg=${cid}`));
});

test('a valid download from a replacement Kubo does not consume the replica’s storage budget', async t => {
    const f = fixture(t), { copy } = f.replica();
    f.switchAt = `cat?arg=${cid}`;
    assert.deepEqual(await copy(position, f.reserve), { status: 'retry', reason: 'identity_mismatch' });
    assert.equal(f.reservations.size, 0);
    assert.deepEqual(writes(f), []);
});

test('bad bytes from another Kubo leave the message eligible for a retry on the original peer', async t => {
    const f = fixture(t), { copy } = f.replica();
    f.switchAt = `cat?arg=${cid}`;
    for (const body of [Buffer.from('wrong bytes'), Buffer.alloc(131073)]) {
        f.peer = localPeerId;
        f.bytes = body;
        assert.deepEqual(await copy(position, f.reserve), { status: 'retry', reason: 'identity_mismatch' });
    }
    assert.equal(f.reservations.size, 0);
    f.switchAt = null;
    f.peer = localPeerId;
    f.bytes = bytes;
    assert.equal((await copy(position, f.reserve)).status, 'pinned');
});

test('if Kubo stops answering after a bad download, the replica retries instead of declaring a conflict', async t => {
    const f = fixture(t), { copy } = f.replica();
    f.disconnectAt = `cat?arg=${cid}`;
    f.bytes = Buffer.from('wrong bytes');
    assert.deepEqual(await copy(position, f.reserve), { status: 'retry', reason: 'identity_unavailable' });
    assert.equal(f.reservations.size, 0);
});

test('require a positive reservation and an unambiguous pin lookup before writing', async t => {
    const f = fixture(t), { copy } = f.replica();
    assert.equal((await copy(position, () => false)).status, 'capacity');
    await assert.rejects(copy(position, () => { throw new Error('storage failure'); }), /storage failure/);
    const stop = new AbortController();
    const interrupted = await copy(position, () => { stop.abort(); return true; }, stop.signal);
    assert.equal(interrupted.status, 'retry');
    f.lsError = 'service error';
    assert.equal((await copy(position, f.reserve)).reason, 'pin_uncertain');
    assert.deepEqual(writes(f), []);
    f.lsError = `path '${cid}' is not pinned`;
    assert.equal((await copy(position, f.reserve)).reason, 'pin_missing');
    assert.equal(writes(f).length, 1);
});

test('a different peer answering the pin lookup must not receive a pin request', async t => {
    const f = fixture(t), { copy } = f.replica();
    f.switchAt = `pin/ls?arg=${cid}&offline=true`;
    assert.deepEqual(await copy(position, f.reserve), { status: 'retry', reason: 'identity_mismatch', cid });
    assert.deepEqual(writes(f), []);
    assert.equal(f.reservations.get(cid), bytes.length);
});

test('a missing pin on a different peer cannot confirm loss after a write', async t => {
    const f = fixture(t), { copy } = f.replica();
    f.switchAt = `pin/add?arg=${cid}&offline=true`;
    f.lsError = `path '${cid}' is not pinned`;
    assert.deepEqual(await copy(position, f.reserve), { status: 'retry', reason: 'identity_mismatch', cid });
    assert.equal(writes(f).length, 1);
});

test('a missing pin, missing block or conflicting bytes on another peer cannot settle an audit', async t => {
    const f = fixture(t), { audit } = f.replica();
    f.switchAt = `pin/ls?arg=${cid}&offline=true`;
    assert.equal(await audit(cid), 'identity_mismatch');
    f.pin = 'recursive';
    f.switchAt = `block/get?arg=${cid}&offline=true`;
    f.offline = Buffer.from('wrong bytes');
    for (const absent of [true, false]) {
        f.peer = localPeerId;
        f.absent = absent;
        assert.equal(await audit(cid), 'identity_mismatch');
    }
    assert.deepEqual(writes(f), []);
});

test('a pending download leaves the replica free to retry without reserving space', async t => {
    const f = fixture(t), { copy } = f.replica();
    f.pending = `cat?arg=${cid}`;
    assert.deepEqual(await copy(position, f.reserve), { status: 'retry', reason: 'http_failure' });
    assert.equal(f.reservations.size, 0);
    assert.deepEqual(writes(f), []);
    f.pending = undefined;
    assert.deepEqual(await copy(position, f.reserve), { status: 'pinned', cid });
});

test('a pending offline read leaves the pin unconfirmed until the next audit', async t => {
    const f = fixture(t), { copy, audit } = f.replica();
    f.pending = `block/get?arg=${cid}&offline=true`;
    assert.deepEqual(await copy(position, f.reserve), { status: 'retry', reason: 'pin_uncertain', cid });
    assert.deepEqual([...f.reservations], [[cid, bytes.length]]);
    f.pending = undefined;
    assert.equal(await audit(cid), 'pinned');
    assert.equal(writes(f).length, 1);
});

test('lost pin reply: a new reader confirms the reserved copy without another fetch or write', async t => {
    const f = fixture(t);
    f.lost = true;
    assert.deepEqual(await f.replica().copy(position, f.reserve), { status: 'retry', reason: 'pin_uncertain', cid });
    assert.deepEqual([...f.reservations], [[cid, bytes.length]]);
    assert.equal(writes(f).length, 1);
    assert.ok(f.calls.indexOf('reserve') < f.calls.indexOf(writes(f)[0]));
    f.calls = [];
    const { audit } = f.replica();
    assert.equal(await audit(cid), 'pinned');
    assert.deepEqual(f.calls, ['id', `pin/ls?arg=${cid}&offline=true`, `block/get?arg=${cid}&offline=true`, 'id']);
    f.absent = true;
    assert.equal(await audit(cid), 'block_missing');
    f.absent = false;
    f.offline = Buffer.from('wrong bytes');
    assert.equal(await audit(cid), 'conflict');
    assert.deepEqual(writes(f), []);
});

test('replace indirect retention with an independent pin only after reservation', async t => {
    const f = fixture(t), { copy, audit } = f.replica();
    f.pin = 'indirect through invalid';
    assert.equal((await copy(position, f.reserve)).reason, 'pin_uncertain');
    f.pin = 'indirect through bafybeih5tfo4sezpqn6x65it2mxnj74zd3t5x6fdg7w3dr6uhlfzo5ob2m';
    assert.equal(await audit(cid), 'pin_missing');
    assert.equal((await copy(position, () => false)).status, 'capacity');
    assert.deepEqual(writes(f), []);
    assert.deepEqual(await copy(position, f.reserve), { status: 'pinned', cid });
    assert.equal(writes(f).length, 1);
});

test('reuse direct and recursive pins, detect removal and repair only after fresh verification', async t => {
    const f = fixture(t), { copy, audit } = f.replica();
    for (const pin of ['direct', 'recursive']) {
        f.pin = pin;
        assert.deepEqual(await copy(position, f.reserve), { status: 'pinned', cid });
    }
    assert.equal(f.reservations.get(cid), bytes.length);
    f.pin = null;
    assert.equal(await audit(cid), 'pin_missing');
    f.publisher = other;
    assert.equal((await copy(position, f.reserve)).status, 'rejected');
    assert.deepEqual(writes(f), []);
    f.publisher = publisher;
    assert.deepEqual(await copy(position, f.reserve), { status: 'pinned', cid });
    assert.equal(writes(f).length, 1);
    f.pin = null;
    f.reply = receiptBlockCid(Buffer.from('different'));
    assert.equal((await copy(position, f.reserve)).reason, 'pin_uncertain');
});
