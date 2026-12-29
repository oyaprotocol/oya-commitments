import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { Interface, id } from 'ethers';
import { discoverLedger } from '../src/discover-ledger.mjs';

const ledger = `0x${'11'.repeat(20)}`;
const topic = '0xce2d845fcf02211a951a2153c1ddf64ec48ef6d54644ea188101f10018b871dc';
const tx = `0x${'ab'.repeat(32)}`;
const log = { address: ledger, topics: [topic], transactionHash: tx, blockNumber: '0x5', logIndex: '0x1', removed: false };
async function fixture(t) {
    const results = { eth_chainId: '0x1', eth_blockNumber: '0x8', eth_getLogs: [] }, calls = [];
    const server = createServer(async (req, res) => {
        let data = '';
        for await (const chunk of req) data += chunk;
        const call = JSON.parse(data);
        calls.push(call);
        res.end(JSON.stringify({ jsonrpc: '2.0', id: call.id, result: typeof results[call.method] === 'function' ? results[call.method](call) : results[call.method] }));
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => { server.closeAllConnections(); server.close(); });
    const rpcUrl = `http://127.0.0.1:${server.address().port}`;
    const scan = (from = 5, to = 8, limit, cid) => discoverLedger(from, to, { chainId: 1, ledgerContract: ledger, rpcUrl, ipfsUrl: rpcUrl }, limit, cid);
    return { results, calls, scan, rpcUrl };
}

test('returns verifier records in chain order from a single address and topic query', async t => {
    const { results, calls, scan } = await fixture(t);
    results.eth_getLogs = [{ ...log, blockNumber: '0x8', logIndex: '0x0', transactionHash: `0x${'cd'.repeat(32)}` }, log];
    const records = await scan();
    assert.deepEqual(records, [{ transactionHash: tx, logIndex: 1 }, { transactionHash: results.eth_getLogs[0].transactionHash, logIndex: 0 }]);
    assert.deepEqual(calls.map(c => c.method), ['eth_chainId', 'eth_blockNumber', 'eth_getLogs']);
    assert.deepEqual(calls[2].params, [{ fromBlock: '0x5', toBlock: '0x8', address: ledger, topics: [topic] }]);
    results.eth_getLogs = [];
    assert.deepEqual(await scan(), []);
});

const cid = 'bafkreieavmhzjt7jxlr7wimq2t4kic6gzoylrbvanocxpid2vvhsfvv37y';
const otherCid = 'bafkreid3dn3d52hwf24i4r2cu5qpsewqwgn42wfsxfejtf4exlgblj7u24';
const abi = new Interface(['event Log(address indexed node, bytes32 indexed cidKeccak256Hash, string cid)']);
const event = value => ({ ...log, ...abi.encodeEventLog('Log', [ledger, id(value), value]) });

test('finds repeated CID claims in a block too large to enumerate', async t => {
    const { results, calls, rpcUrl } = await fixture(t);
    const match = event(cid), unrelated = event(otherCid);
    const block = Array.from({ length: 250 }, (_, i) => ({ ...([6, 99].includes(i) ? match : unrelated), logIndex: `0x${i.toString(16)}` }));
    results.eth_getLogs = ({ params: [filter] }) => filter.topics.length === 1 ? block : block.filter(row => row.topics[2] === filter.topics[2]).reverse();
    const cwd = await mkdtemp(join(tmpdir(), 'discovery-'));
    t.after(() => rm(cwd, { recursive: true, force: true }));
    const settings = join(cwd, 'reader.json');
    await writeFile(settings, JSON.stringify({ chainId: 1, ledgerContract: ledger, rpcUrl, ipfsUrl: rpcUrl }));
    const cli = fileURLToPath(new URL('../src/discover-ledger.mjs', import.meta.url));
    const run = (...args) => promisify(execFile)(process.execPath, [cli, ...args], { cwd, env: { OYA_LEDGER_EVIDENCE_SETTINGS: settings } });
    await assert.rejects(run('5', '5'), e => e.code === 1 && e.stdout === '');
    const { stdout } = await run('--cid', cid, '5', '5');
    assert.deepEqual(JSON.parse(stdout), [6, 99].map(logIndex => ({ transactionHash: tx, logIndex, cid })));
    assert.deepEqual(calls.at(-1).params, [{ fromBlock: '0x5', toBlock: '0x5', address: ledger, topics: [topic, null, id(cid)] }]);
    results.eth_getLogs = [];
    assert.deepEqual(JSON.parse((await run('--cid', cid, '5', '5', settings)).stdout), []);
    const before = calls.length;
    await assert.rejects(run('--cid', 'not-a-cid', '5', '5'), e => e.code === 1 && e.stdout === '' && /lowercase Base32 CIDv1/.test(e.stderr));
    assert.equal(calls.length, before);
    for (const bad of [unrelated, { ...match, data: unrelated.data }]) {
        results.eth_getLogs = [match, bad];
        await assert.rejects(run('--cid', cid, '5', '5'), e => e.code === 1 && e.stdout === '' &&
            e.stderr.trim() === 'Cannot verify returned Ledger event against the requested CID for blocks 5-5. Check the RPC provider.');
    }
});

test('rejects a whole CID lookup on contradictory event data or a later failed chunk', async t => {
    const { results, scan, calls } = await fixture(t);
    const valid = event(cid);
    for (const bad of [event(otherCid), { ...valid, data: event(otherCid).data }, { ...valid, removed: true }]) {
        results.eth_getLogs = [valid, { ...bad, logIndex: '0x2' }];
        await assert.rejects(scan(5, 8, undefined, cid), /5-8/);
    }
    results.eth_blockNumber = '0x403';
    results.eth_getLogs = ({ params: [filter] }) => filter.fromBlock === '0x0' ? [valid] : null;
    await assert.rejects(scan(0, 1027, undefined, cid), /1024-1027/);
    assert.deepEqual(calls.slice(-2).map(c => c.params[0].topics), [[topic, null, id(cid)], [topic, null, id(cid)]]);
});

test('rejects a transaction in two blocks within one reply or across queries', async t => {
    const { results, scan } = await fixture(t);
    const first = { ...event(cid), blockNumber: '0x0' };
    results.eth_getLogs = [first, { ...first, blockNumber: '0x8', logIndex: '0x2' }];
    await assert.rejects(scan(0, 8), /blocks 0 and 8/);

    results.eth_blockNumber = '0x400';
    const second = { ...first, blockNumber: '0x400', transactionHash: `0x${'AB'.repeat(32)}` };
    results.eth_getLogs = ({ params: [filter] }) => [filter.fromBlock === '0x0' ? first : second];
    await assert.rejects(scan(0, 1024, undefined, cid), /blocks 0 and 1024/);

    second.transactionHash = id('another publication');
    assert.deepEqual(await scan(0, 1024, undefined, cid), [tx, second.transactionHash].map(transactionHash =>
        ({ transactionHash, logIndex: 1, cid })));
});

test('chunks adjacent ranges and rejects incomplete or over-limit scans', async t => {
    const { results, calls, scan } = await fixture(t);
    results.eth_blockNumber = '0x900';
    const atStart = filter => ({ ...log, blockNumber: filter.fromBlock, transactionHash: id(filter.fromBlock) });
    results.eth_getLogs = ({ params: [filter] }) => [atStart(filter)];
    assert.equal((await scan(0, 2048)).length, 3);
    assert.deepEqual(calls.slice(2).map(c => [c.params[0].fromBlock, c.params[0].toBlock]),
        [['0x0', '0x3ff'], ['0x400', '0x7ff'], ['0x800', '0x800']]);
    // The second response repeats a valid position from the first chunk.
    results.eth_getLogs = [log];
    await assert.rejects(scan(0, 2048), /1024-2047/);
    results.eth_getLogs = ({ params: [filter] }) => Array.from({ length: 17 }, (_, i) =>
        ({ ...atStart(filter), logIndex: `0x${i.toString(16)}` }));
    await assert.rejects(scan(0, 2048, 32), /Too many records/);
    assert.equal(calls.at(-1).params[0].fromBlock, '0x400');
});

test('rejects invalid ranges, the wrong chain and future blocks before log lookup', async t => {
    const { results, calls, scan } = await fixture(t);
    for (const [from, to] of [[-1, 1], [1, 0], [0, Number.MAX_SAFE_INTEGER + 1], [0, Infinity]]) await assert.rejects(scan(from, to));
    assert.equal(calls.length, 0);
    await assert.rejects(scan(8, 9));
    results.eth_chainId = '0x2';
    await assert.rejects(scan());
    assert.deepEqual(calls.map(c => c.method), ['eth_chainId', 'eth_blockNumber', 'eth_chainId']);
});

test('CLI uses operator-selected settings, lets an explicit file win and never searches cwd', async t => {
    const { rpcUrl, calls } = await fixture(t);
    const cwd = await mkdtemp(join(tmpdir(), 'discovery-'));
    t.after(() => rm(cwd, { recursive: true, force: true }));
    const file = join(cwd, 'evidence.json');
    await writeFile(file, JSON.stringify({ chainId: 1, ledgerContract: ledger, rpcUrl, ipfsUrl: rpcUrl }));
    const cli = fileURLToPath(new URL('../src/discover-ledger.mjs', import.meta.url));
    const run = (env, ...args) => promisify(execFile)(process.execPath, [cli, '5', '8', ...args], { cwd, env });
    assert.deepEqual(JSON.parse((await run({ OYA_LEDGER_EVIDENCE_SETTINGS: file })).stdout), []);
    assert.deepEqual(JSON.parse((await run({ OYA_LEDGER_EVIDENCE_SETTINGS: '/missing' }, 'evidence.json')).stdout), []);
    const before = calls.length;
    for (const [env, ...args] of [[{}], [{ OYA_LEDGER_EVIDENCE_SETTINGS: 'evidence.json' }],
        [{ OYA_LEDGER_EVIDENCE_SETTINGS: file }, 'missing.json']]) {
        await assert.rejects(run(env, ...args), e => e.code === 1 && e.stdout === '' && e.stderr.includes('FROM TO SETTINGS'));
    }
    assert.equal(calls.length, before);
});

test('rejects the whole response for inconsistent locations or filter results', async t => {
    const { results, scan } = await fixture(t);
    for (const bad of [{}, { removed: true }, { blockNumber: '0x4' }, { logIndex: '0x01' },
        { logIndex: '0x20000000000000' }, { address: tx }, { topics: [] }, { transactionHash: null }]) {
        results.eth_getLogs = [log, { ...log, logIndex: '0x2', ...bad }];
        if (!Object.keys(bad).length) results.eth_getLogs = [log, log];
        await assert.rejects(scan());
    }
});
