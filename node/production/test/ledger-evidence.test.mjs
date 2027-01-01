import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { mkdtemp, writeFile, rm, readFile, readdir, stat, symlink, mkdir, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawn } from 'node:child_process';
import { Interface, Wallet, getIcapAddress, id } from 'ethers';
import { publishSignedMessage } from '@oyaprotocol/messages';
import { createIpfsConfig } from '@oyaprotocol/ipfs';
import { hashLedgerCid } from '@oyaprotocol/ethereum';
import { verifyLedgerSnapshot, verifyLedgerEvidence, evidenceExitCode, readEvidenceJson } from '../src/ledger-evidence.mjs';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
function cidFor(bytes, codec = 0x55) {
    const input = Buffer.concat([Buffer.from([1, codec, 0x12, 0x20]), Buffer.from(sha256(bytes), 'hex')]);
    let result = 'b', accumulator = 0, bits = 0;
    for (const byte of input) {
        accumulator = (accumulator << 8) | byte;
        bits += 8;
        while (bits >= 5) { bits -= 5; result += 'abcdefghijklmnopqrstuvwxyz234567'[(accumulator >> bits) & 31]; }
    }
    if (bits) result += 'abcdefghijklmnopqrstuvwxyz234567'[(accumulator << (5 - bits)) & 31];
    return result;
}
const content = Buffer.from([0, 255, 128, 1, 10, 13]);
const cid = cidFor(content);
const txHash = `0x${'ab'.repeat(32)}`;
const blockHash = `0x${'cd'.repeat(32)}`;
const ledger = `0x${'11'.repeat(20)}`;
const node = `0x${'22'.repeat(20)}`;
const other = `0x${'33'.repeat(20)}`;
const abi = new Interface(['event Log(address indexed node, bytes32 indexed cidKeccak256Hash, string cid)']);
const runtime = fileURLToPath(new URL('../', import.meta.url));
const encode = (cid, publisher = node) => abi.encodeEventLog(abi.getEvent('Log'), [publisher, hashLedgerCid(cid), cid]);

async function setup(t) {
    const record = { transactionHash: txHash, logIndex: 7 };
    const state = {
        chain: '0x7a69', block: { hash: blockHash, number: '0x2', timestamp: '0x123', transactions: [txHash] },
        receipt: { transactionHash: txHash, blockHash, blockNumber: '0x2', transactionIndex: '0x0',
            from: other, to: other, contractAddress: null, status: '0x1', gasUsed: '0x8000',
            cumulativeGasUsed: '0x8000', logsBloom: `0x${'00'.repeat(256)}`,
            logs: [{ ...encode(cid), address: ledger, transactionHash: txHash, blockHash, blockNumber: '0x2',
                transactionIndex: '0x0', logIndex: '0x7', removed: false }] },
        cid, content: Buffer.from(content), requests: [], hook: undefined,
    };
    const server = createServer(async (req, res) => {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const text = Buffer.concat(chunks).toString();
        const body = text ? JSON.parse(text) : undefined;
        state.requests.push({ url: req.url, method: req.method, body, auth: req.headers.authorization });
        if (state.hook?.(req, res, body)) return;
        if (req.url === `/api/v0/cat?arg=${state.cid}`) { res.end(state.content); return; }
        if (req.url !== '/rpc') { res.writeHead(500); res.end(); return; }
        const results = { eth_chainId: state.chain, eth_getTransactionReceipt: state.receipt, eth_getBlockByNumber: state.block };
        if (!(body.method in results)) { res.writeHead(500); res.end(); return; }
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: results[body.method] }));
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
    const url = `http://127.0.0.1:${server.address().port}`;
    const config = { chainId: 31337, ledgerContract: ledger,
        rpcUrl: url + '/rpc', ipfsUrl: url, timeoutMs: 3000, requestTimeoutMs: 1000 };
    return { record, config, state, run: () => verifyLedgerEvidence(record, config) };
}
function setContent(f, bytes, codec = 0x55) {
    f.state.content = bytes;
    f.state.cid = cidFor(bytes, codec);
    Object.assign(f.state.receipt.logs[0], encode(f.state.cid));
}
function readOnly(state) {
    for (const request of state.requests) {
        assert.equal(request.method, 'POST');
        if (request.url === '/rpc') assert.ok(['eth_chainId', 'eth_getTransactionReceipt', 'eth_getBlockByNumber'].includes(request.body.method));
        else assert.equal(request.url, `/api/v0/cat?arg=${state.cid}`);
    }
    const routes = state.requests.map(r => r.url === '/rpc' ? r.body.method : r.url);
    assert.equal(new Set(routes).size, routes.length, 'no automatic retries');
    assert.ok(routes.length <= 4);
}

test('source-independent binary log verifies without any job, inbox, signature or node identity setting', async t => {
    const f = await setup(t);
    const report = await f.run();
    assert.equal(report.status, 'verified', JSON.stringify(report));
    assert.equal(report.version, 2);
    assert.equal(evidenceExitCode(report), 0);
    assert.deepEqual(report.block, { number: '2', hash: blockHash, timestamp: '291' });
    assert.equal(report.transactionHash, txHash);
    assert.equal(report.logIndex, 7);
    assert.equal(report.nodeAddress, node);
    assert.equal(report.cid, cid);
    assert.equal(report.contentBytes, content.length);
    assert.deepEqual(report.checks, { ledger: 'verified', availability: 'available', content: 'verified',
        cidBinding: 'verified', semantics: 'not_assessed' });
    assert.equal(report.contentVerification, 'cid_sha256');
    assert.ok(Number.isFinite(Date.parse(report.observedAt)));
    assert.equal(f.state.requests.length, 4);
    assert.deepEqual(f.state.requests[0].body.params, []);
    readOnly(f.state);
});

test('snapshots return content only when requested and verified', async t => {
    const f = await setup(t);
    const snapshot = options => verifyLedgerSnapshot(f.record, f.config, options);
    assert.equal((await snapshot()).content, undefined);
    const saved = await snapshot({ returnContent: true });
    assert.equal(saved.report.status, 'verified');
    assert.deepEqual(Buffer.from(saved.content), content);
    assert.equal(saved.report.content, undefined);
    f.state.content = Buffer.from('wrong');
    const mismatch = await snapshot({ returnContent: true });
    assert.equal(mismatch.report.status, 'mismatch');
    assert.equal(mismatch.content, undefined);
});

test('fixed SHA-256 CID test vector prevents shared fixture encoder mistakes', async t => {
    const f = await setup(t);
    setContent(f, Buffer.from('hello world'));
    // Independent Python hashlib/base64 calculation of CIDv1(raw, sha2-256).
    assert.equal(f.state.cid, 'bafkreifzjut3te2nhyekklss27nh3k72ysco7y32koao5eei66wof36n5e');
    assert.equal((await f.run()).status, 'verified');
});

test('arbitrary JSON, UTF-8, empty and boundary-sized bytes are verified without interpreting semantics', async t => {
    for (const bytes of [Buffer.alloc(0), Buffer.from('{"claim":"not established"}'), Buffer.from('☃\n'), Buffer.alloc(131072, 42)]) {
        const f = await setup(t);
        setContent(f, bytes);
        const report = await f.run();
        assert.equal(report.status, 'verified', JSON.stringify(report));
        assert.equal(report.contentBytes, bytes.length);
        assert.equal(report.checks.semantics, 'not_assessed');
    }
});

test('optional independent expectations are all enforced, including caller distinct from transaction sender', async t => {
    const f = await setup(t);
    Object.assign(f.record, { cid, nodeAddress: node, contentSha256: sha256(content) });
    const report = await f.run();
    assert.equal(report.status, 'verified');
    assert.equal(report.contentVerification, 'cid_sha256_and_expected_sha256');
    assert.equal(report.expected.nodeAddress, node);
});

test('direct-call inspection binds sender, destination and creation metadata on the event receipt', async t => {
    const f = await setup(t), identity = { transactionHash: txHash, nodeAddress: node, cid, contentSha256: sha256(content) };
    for (const [from, to, contractAddress, expected] of [[node, ledger, null, 'verified'], [other, ledger, null, 'mismatch'],
        [node, other, null, 'mismatch'], [node, ledger, other, 'mismatch'], [node, null, ledger, 'mismatch']]) {
        Object.assign(f.state.receipt, { from, to, contractAddress });
        f.state.requests.length = 0;
        const { report } = await verifyLedgerSnapshot(identity, f.config, { directOutcome: 'logged' });
        assert.equal(report.status, expected);
        if (expected === 'verified') assert.equal(report.logIndex, 7);
        else assert.equal(report.reason, 'receipt_identity');
        readOnly(f.state);
    }
});

test('HTTP 206 from Kubo leaves content unchecked after verifying the Ledger event', async t => {
    const f = await setup(t);
    f.state.hook = (req, res) => {
        if (req.url === '/rpc') return false;
        res.writeHead(206, { 'Content-Range': `bytes 0-2/${content.length}` });
        res.end(content.subarray(0, 3));
        return true;
    };
    const report = await f.run();
    assert.equal(report.status, 'unavailable');
    assert.equal(report.reason, 'http_failure');
    assert.equal(report.checks.ledger, 'verified');
    assert.equal(report.checks.availability, 'unavailable');
    assert.equal(report.checks.cidBinding, 'not_checked');
    assert.equal(report.contentBytes, undefined);
    readOnly(f.state);
});

for (const status of [202, 206]) {
    test(`HTTP ${status} from the RPC stops verification even if the JSON parses`, async t => {
        const f = await setup(t);
        f.state.hook = (req, res) => {
            if (req.url === '/rpc') res.statusCode = status;
        };
        const report = await f.run();
        assert.equal(report.status, 'unavailable');
        assert.equal(report.checks.ledger, 'unavailable');
        assert.equal(f.state.requests.length, 1);
    });
}

test('a short Kubo stream is unavailable even when HTTP ends cleanly after a 200', async t => {
    const f = await setup(t);
    setContent(f, Buffer.from('first leaf and missing leaf'), 0x70);
    f.state.hook = (req, res) => {
        if (req.url === '/rpc') return false;
        res.writeHead(200, { 'X-Content-Length': f.state.content.length, Trailer: 'X-Stream-Error' });
        res.write('first leaf');
        res.addTrailers({ 'X-Stream-Error': 'provider-secret' });
        res.end();
        return true;
    };
    const report = await f.run();
    assert.equal(report.status, 'unavailable');
    assert.equal(report.reason, 'transport_failure');
    assert.equal(report.checks.ledger, 'verified');
    assert.equal(report.checks.availability, 'unavailable');
    assert.equal(report.checks.content, 'not_checked');
    assert.equal(report.contentBytes, undefined);
    assert.ok(!JSON.stringify(report).includes('provider-secret'));
    readOnly(f.state);
});

test('only cat uses Kubo’s advertised byte count, including zero', async t => {
    for (const bytes of [content, Buffer.alloc(0)]) {
        const f = await setup(t);
        setContent(f, bytes);
        f.state.hook = (req, res) => {
            res.setHeader('X-Content-Length', req.url === '/rpc' ? 1 : bytes.length);
        };
        assert.equal((await f.run()).status, 'verified');
    }
});

test('non-raw codecs report partial integrity unless an independent content digest is supplied', async t => {
    for (const codec of [0x70, 0x71]) {
        const f = await setup(t);
        setContent(f, Buffer.from('retrieved projection, not the root block'), codec);
        let report = await f.run();
        assert.equal(report.status, 'partial');
        assert.equal(evidenceExitCode(report), 4);
        assert.equal(report.checks.ledger, 'verified');
        assert.equal(report.checks.availability, 'available');
        assert.equal(report.checks.content, 'unsupported');
        assert.equal(report.checks.cidBinding, 'not_checked');
        assert.equal(report.contentVerification, null);
        f.record.contentSha256 = sha256(f.state.content);
        report = await f.run();
        assert.equal(report.status, 'verified');
        assert.equal(report.contentVerification, 'expected_sha256');
        assert.equal(report.checks.cidBinding, 'not_checked');
        f.state.content = Buffer.from('substituted bytes');
        report = await f.run();
        assert.equal(report.status, 'mismatch');
        assert.equal(report.reason, 'expected_content');
        assert.equal(report.checks.availability, 'available');
    }
});

test('wrong bytes remain available but fail integrity; an expected hash cannot override a raw CID', async t => {
    const f = await setup(t);
    f.state.content = Buffer.from('corrupt');
    f.record.contentSha256 = sha256(f.state.content);
    const report = await f.run();
    assert.equal(report.reason, 'cid_content');
    assert.equal(report.checks.ledger, 'verified');
    assert.equal(report.checks.availability, 'available');
    assert.equal(report.checks.content, 'mismatch');
    assert.equal(report.checks.cidBinding, 'mismatch');
});

test('checks the receipt transaction position before fetching Ledger content', async t => {
    const { state, run } = await setup(t);
    const otherTx = `0x${'ef'.repeat(32)}`;
    state.receipt.transactionIndex = '0x1';
    state.receipt.logs[0].transactionIndex = '0x1';
    for (const transactions of [[txHash, otherTx], [txHash], undefined]) {
        state.block.transactions = transactions;
        const report = await run();
        assert.equal(report.status, 'mismatch');
        assert.equal(report.reason, 'block_transaction');
        assert.equal(report.checks.ledger, 'mismatch');
    }
    assert.ok(state.requests.every(request => request.url === '/rpc'));
    state.block.transactions = [otherTx, txHash];
    assert.equal((await run()).status, 'verified');
});

test('selects block-global log index, not array offset or any matching event', async t => {
    const f = await setup(t);
    f.state.receipt.logs.unshift({ ...f.state.receipt.logs[0], logIndex: '0x6', ...encode(cid, other) });
    f.record.nodeAddress = node;
    assert.equal((await f.run()).status, 'verified');
    f.record.logIndex = 6;
    assert.equal((await f.run()).reason, 'node_identity');
    f.record.logIndex = 1;
    assert.equal((await f.run()).reason, 'log_missing');
});

test('index-free lookup skips an opaque Ledger entry from the same publisher', async t => {
    const f = await setup(t);
    delete f.record.logIndex;
    Object.assign(f.record, { cid, nodeAddress: node, contentSha256: sha256(content) });
    const label = 'batch note';
    f.state.receipt.logs.unshift({ ...f.state.receipt.logs[0], logIndex: '0x6',
        ...abi.encodeEventLog(abi.getEvent('Log'), [node, id(label), label]) });
    const report = await f.run();
    assert.equal(report.status, 'verified');
    assert.equal(report.logIndex, 7);
    readOnly(f.state);
});

test('contract creation and unrelated malformed Ledger event do not constrain the selected valid log', async t => {
    const f = await setup(t);
    f.state.receipt.to = null;
    f.state.receipt.contractAddress = other;
    f.state.receipt.logs.push({ ...f.state.receipt.logs[0], logIndex: '0x8', data: '0x' });
    assert.equal((await f.run()).status, 'verified');
});

const mismatchCases = [
    ['expected publisher', f => { f.record.nodeAddress = other; }],
    ['expected CID', f => { f.record.cid = cidFor(Buffer.from('other')); }],
    ['expected digest', f => { f.record.contentSha256 = '0'.repeat(64); }],
    ['expected Ledger', f => { f.config.ledgerContract = other; }],
    ['oversized block number', f => { f.state.receipt.blockNumber = '0x' + 'f'.repeat(65); }],
    ['chain', f => { f.state.chain = '0x1'; }],
    ['noncanonical chain quantity', f => { f.state.chain = '0x07a69'; }],
    ['receipt hash', f => { f.state.receipt.transactionHash = blockHash; }],
    ['reverted receipt', f => { f.state.receipt.status = '0x0'; }],
    ['malformed receipt', f => { f.state.receipt = {}; }],
    ['missing event', f => { f.state.receipt.logs = []; }],
    ['duplicate index', f => { f.state.receipt.logs.push(structuredClone(f.state.receipt.logs[0])); }],
    ['wrong log contract', f => { f.state.receipt.logs[0].address = other; }],
    ['unrelated event', f => { f.state.receipt.logs[0].topics[0] = blockHash; }],
    ['wrong CID hash', f => { f.state.receipt.logs[0].topics[2] = blockHash; }],
    ['malformed event data', f => { f.state.receipt.logs[0].data = '0x'; }],
    ['removed event', f => { f.state.receipt.logs[0].removed = true; }],
    ['malformed removed', f => { f.state.receipt.logs[0].removed = 'false'; }],
    ['log block number', f => { f.state.receipt.logs[0].blockNumber = '0x3'; }],
    ['log block hash', f => { f.state.receipt.logs[0].blockHash = txHash; }],
    ['log transaction hash', f => { f.state.receipt.logs[0].transactionHash = blockHash; }],
    ['log transaction index', f => { f.state.receipt.logs[0].transactionIndex = '0x1'; }],
    ['block hash changed', f => { f.state.block.hash = txHash; }],
    ['block number changed', f => { f.state.block.number = '0x3'; }],
    ['malformed block timestamp', f => { f.state.block.timestamp = 'today'; }],
    ['wrong bytes', f => { f.state.content = Buffer.from('different'); }],
];
for (const [name, mutate] of mismatchCases) {
    test(`mismatch: ${name}`, async t => {
        const f = await setup(t);
        mutate(f);
        const report = await f.run();
        assert.equal(report.status, 'mismatch', JSON.stringify(report));
        assert.equal(evidenceExitCode(report), 2);
        readOnly(f.state);
    });
}

test('unsupported CID syntax in a validly encoded event fails before content retrieval', async t => {
    const f = await setup(t);
    // Ledger accepts opaque strings; this verifier deliberately accepts only the kernel CID format.
    const invalid = 'https://untrusted.example/private';
    Object.assign(f.state.receipt.logs[0], abi.encodeEventLog(abi.getEvent('Log'), [node, blockHash, invalid]));
    const report = await f.run();
    assert.equal(report.status, 'mismatch');
    assert.equal(report.stage, 'event');
    assert.equal(report.checks.availability, 'not_checked');
    assert.ok(!JSON.stringify(report).includes('untrusted.example'));
    assert.ok(f.state.requests.every(req => req.url === '/rpc'));
});

test('binary content never supplies endpoints or executable validators', async t => {
    const f = await setup(t);
    setContent(f, Buffer.from('{"rpcUrl":"https://untrusted.example","validator":"throw Error()"}'));
    assert.equal((await f.run()).status, 'verified');
    readOnly(f.state);
});

test('missing, array and primitive inputs fail closed without throwing or performing HTTP', async t => {
    const f = await setup(t);
    for (const invalid of [undefined, null, [], true, 12, 'secret']) {
        assert.equal((await verifyLedgerEvidence(invalid, f.config)).reason, 'invalid_record');
        assert.equal((await verifyLedgerEvidence(f.record, invalid)).reason, 'invalid_settings');
    }
    assert.equal(f.state.requests.length, 0);
});

test('duplicate CIDs at different log indices are independently selectable', async t => {
    const f = await setup(t);
    f.state.receipt.logs.push({ ...f.state.receipt.logs[0], logIndex: '0x8' });
    f.record.logIndex = 8;
    const report = await f.run();
    assert.equal(report.status, 'verified');
    assert.equal(report.logIndex, 8);
});

test('invalid record fields and obsolete job inputs fail before HTTP', async t => {
    for (const patch of [{ transactionHash: 'private-invalid' }, { transactionHash: txHash + '\n' },
        { logIndex: -1 }, { logIndex: '7' }, { logIndex: 1.5 }, { logIndex: Number.MAX_SAFE_INTEGER + 1 },
        { logIndex: null }, { logIndex: undefined }, { cid: '../secret' }, { cid: cid + 'a' },
        { contentSha256: 'secret' }, { contentSha256: 'A'.repeat(64) }, { nodeAddress: 'bad' },
        { target: 'old-job' }, { message: {} }, { rpcUrl: 'https://untrusted.example' }]) {
        const f = await setup(t);
        Object.assign(f.record, patch);
        assert.equal((await f.run()).reason, 'invalid_record');
        assert.equal(f.state.requests.length, 0);
    }
});

test('invalid addresses fail before HTTP without echoing inputs', async t => {
    for (const value of [null, {}, 'secret-address', '0x8ba1f109551bD432803012645Ac136ddd64DBA72\n',
        '0x8Ba1f109551bD432803012645Ac136ddd64DBA72', 'XE65GB6LDNXYOFTX0NSV3FUWKOWIXAMJK37', `0x${'0'.repeat(40)}`]) {
        for (const scope of ['record', 'config']) {
            const f = await setup(t);
            f[scope][scope === 'record' ? 'nodeAddress' : 'ledgerContract'] = value;
            const report = await f.run();
            assert.equal(report.status, 'mismatch');
            assert.equal(report.stage, 'input');
            assert.equal(f.state.requests.length, 0);
            assert.equal(report.expected, undefined);
            assert.ok(!JSON.stringify(report).includes('secret-address'));
        }
    }
});

test('hex casing, prefixless hex and direct ICAP preserve normalized expected identities', async t => {
    for (const form of [value => value.toLowerCase(), value => `0x${value.slice(2).toUpperCase()}`,
        value => value.slice(2), getIcapAddress]) {
        const f = await setup(t);
        const address = '0x8ba1f109551bD432803012645Ac136ddd64DBA72';
        f.config.ledgerContract = f.record.nodeAddress = form(address);
        f.state.receipt.logs[0].address = address;
        Object.assign(f.state.receipt.logs[0], encode(cid, address));
        const report = await f.run();
        assert.equal(report.status, 'verified');
        assert.equal(report.expected.nodeAddress, address.toLowerCase());
        assert.equal(report.expected.ledgerContract, address.toLowerCase());
    }
});

for (const field of ['receipt', 'block']) {
    test(`missing ${field} is unavailable`, async t => {
        const f = await setup(t);
        f.state[field] = null;
        const report = await f.run();
        assert.equal(report.status, 'unavailable');
        assert.equal(report.checks.ledger, 'unavailable');
        assert.equal(report.checks.availability, 'not_checked');
        readOnly(f.state);
    });
}
for (const route of ['/rpc', `/api/v0/cat?arg=${cid}`]) {
    for (const kind of ['http', 'oversize', 'chunked', 'timeout', 'body_timeout', 'redirect', 'disconnect', 'corrupt']) {
        test(`${route} ${kind} is bounded and sanitized`, async t => {
            const f = await setup(t);
            f.config.requestTimeoutMs = 80;
            f.state.hook = (req, res) => {
                if (req.url !== route) return false;
                if (kind === 'http') { res.writeHead(503); res.end('provider-secret'); }
                if (kind === 'oversize') { res.writeHead(200, { 'content-length': 200000 }); res.end(); }
                if (kind === 'chunked') { res.writeHead(200); res.end('x'.repeat(131073)); }
                if (kind === 'timeout') { /* Client must abort a stalled response. */ }
                if (kind === 'body_timeout') { res.writeHead(200); res.write('{'); }
                if (kind === 'redirect') { res.writeHead(307, { location: '/forbidden' }); res.end(); }
                if (kind === 'disconnect') res.destroy();
                if (kind === 'corrupt') res.end('provider-secret');
                return true;
            };
            const report = await f.run();
            assert.equal(report.status, kind === 'corrupt' ? 'mismatch' : 'unavailable', JSON.stringify(report));
            if (route !== '/rpc') {
                assert.equal(report.checks.ledger, 'verified');
                assert.equal(report.checks.availability, kind === 'corrupt' ? 'available' : 'unavailable');
            }
            assert.ok(!JSON.stringify(report).includes('provider-secret'));
            readOnly(f.state);
        });
    }
}
for (const code of [301, 302, 303, 307, 308]) {
    test(`redirect ${code} cannot forward credentials`, async t => {
        const destination = await setup(t);
        for (const route of ['/rpc', `/api/v0/cat?arg=${cid}`]) {
            const f = await setup(t);
            f.config.rpcAuthorization = f.config.ipfsAuthorization = 'Bearer redirect-secret';
            f.state.hook = (req, res) => {
                if (req.url !== route) return false;
                res.writeHead(code, { location: destination.config.rpcUrl }); res.end(); return true;
            };
            const report = await f.run();
            assert.equal(report.status, 'unavailable');
            assert.equal(destination.state.requests.length, 0);
            assert.ok(!JSON.stringify(report).includes('redirect-secret'));
            readOnly(f.state);
        }
    });
}

test('unreachable endpoint and HTTP 404 content are unavailable', async t => {
    const f = await setup(t);
    const closed = createServer();
    await new Promise(resolve => closed.listen(0, '127.0.0.1', resolve));
    const port = closed.address().port;
    await new Promise(resolve => closed.close(resolve));
    const original = f.config.rpcUrl;
    f.config.rpcUrl = `http://127.0.0.1:${port}`;
    assert.equal((await f.run()).reason, 'transport_failure');
    f.config.rpcUrl = original;
    f.state.hook = (req, res) => {
        if (!req.url.startsWith('/api/')) return false;
        res.writeHead(404); res.end('not found'); return true;
    };
    const report = await f.run();
    assert.equal(report.status, 'unavailable');
    assert.equal(report.checks.ledger, 'verified');
    assert.equal(report.checks.availability, 'unavailable');
});

test('cancellation during a local content check takes precedence over its result', async t => {
    const f = await setup(t);
    const controller = new AbortController();
    const { report } = await verifyLedgerSnapshot(f.record, f.config, {
        signal: controller.signal,
        async shouldFetchContent() {
            await Promise.resolve();
            controller.abort();
            return false;
        },
    });
    assert.equal(report.reason, 'deadline');
    assert.equal(report.status, 'unavailable');
    assert.ok(f.state.requests.every(request => request.url === '/rpc'));
});

test('overall deadline bounds multiple reads', async t => {
    const f = await setup(t);
    f.config.timeoutMs = 80;
    f.state.hook = (_req, res, body) => {
        if (body?.method === 'eth_chainId') {
            setTimeout(() => res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: f.state.chain })), 40);
            return true;
        }
        return body?.method === 'eth_getTransactionReceipt';
    };
    const report = await f.run();
    assert.equal(report.reason, 'deadline');
    assert.equal(report.status, 'unavailable');
    readOnly(f.state);
});

test('RPC failures and malformed envelopes are distinguished and sanitized', async t => {
    for (const variant of ['error', 'id', 'version', 'both', 'neither', 'utf8']) {
        const f = await setup(t);
        f.state.hook = (req, res, body) => {
            if (req.url !== '/rpc') return false;
            const reply = { jsonrpc: '2.0', id: body.id, result: '0x7a69' };
            if (variant === 'id') reply.id = 999;
            if (variant === 'version') reply.jsonrpc = '1.0';
            if (['error', 'both'].includes(variant)) reply.error = { code: -32000, message: 'private-provider-detail' };
            if (['error', 'neither'].includes(variant)) delete reply.result;
            res.end(variant === 'utf8' ? Buffer.from([255]) : JSON.stringify(reply));
            return true;
        };
        const report = await f.run();
        assert.equal(report.status, variant === 'error' ? 'unavailable' : 'mismatch');
        assert.ok(!JSON.stringify(report).includes('private-provider-detail'));
        readOnly(f.state);
    }
});

for (const delimiter of ['?', '#']) {
    test(`rejects a Kubo base ending in ${delimiter} before any HTTP request`, async t => {
        const f = await setup(t);
        f.config.ipfsUrl += `/reader${delimiter}`;
        assert.equal((await f.run()).reason, 'invalid_settings');
        assert.equal(f.state.requests.length, 0);
    });
}

test('strict settings reject unsafe endpoints, credentials, old inbox settings and excessive limits before HTTP', async t => {
    for (const patch of [{ privateKey: 'not-used' }, { target: '' }, { chainId: 0 }, { chainId: '31337' },
        { nodeAddress: node }, { inboxUrl: 'https://inbox.example' }, { ledgerContract: 'bad' },
        { rpcUrl: 'http://remote.example' }, { ipfsUrl: 'file:///etc/passwd' },
        { rpcUrl: 'https://user:secret@example.com' }, { ipfsUrl: 'https://example.com?secret=1' },
        { ipfsUrl: 'https://example.com#fragment' }, { timeoutMs: 120001 }, { requestTimeoutMs: 30001 },
        { requestTimeoutMs: 0 }, { rpcAuthorization: 'secret\nvalue' }]) {
        const f = await setup(t);
        Object.assign(f.config, patch);
        assert.equal((await f.run()).reason, 'invalid_settings');
        assert.equal(f.state.requests.length, 0);
    }
});

async function cli(recordPath, configPath, alias = false, args = [], cwd, preload = !args.length && join(runtime, 'test/evidence-read-guard.mjs')) {
    return runNode([...(preload ? ['--import', preload] : []),
        ...(alias ? [join(runtime, 'src/inbox/client.mjs'), 'evidence'] : [join(runtime, 'src/verify-ledger.mjs')]),
        recordPath, configPath, ...args], cwd);
}
function runNode(args, cwd) {
    return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, args, { cwd, timeout: 15000,
            env: { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR, OYA_NODE_PRIVATE_KEY: 'must-not-read',
                OYA_AGENT_PRIVATE_KEY: 'must-not-read', OYA_RPC_AUTHORIZATION: 'must-not-inherit' },
        });
        let stdout = '', stderr = '';
        child.stdout.on('data', chunk => { stdout += chunk; });
        child.stderr.on('data', chunk => { stderr += chunk; });
        child.on('error', reject);
        child.on('close', code => resolve({ code, stdout, stderr }));
    });
}
for (const alias of [false, true]) {
    test(`real ${alias ? 'alias' : 'standalone'} CLI uses only explicit reads and reports all exit codes`, async t => {
        const f = await setup(t);
        const dir = await mkdtemp(join(tmpdir(), 'oya-evidence-'));
        t.after(() => rm(dir, { recursive: true, force: true }));
        const recordPath = join(dir, 'log.json'), configPath = join(dir, 'settings.json');
        f.config.rpcAuthorization = 'Bearer test-rpc-only';
        f.config.ipfsAuthorization = 'Bearer test-ipfs-only';
        const recordText = JSON.stringify(f.record), configText = JSON.stringify(f.config);
        await writeFile(recordPath, recordText);
        await writeFile(configPath, configText);
        for (const [status, code] of [['verified', 0], ['partial', 4], ['mismatch', 2], ['unavailable', 3]]) {
            f.state.requests = [];
            if (status === 'partial') setContent(f, content, 0x70);
            if (status === 'mismatch') { setContent(f, content); f.state.content = Buffer.from('wrong'); }
            if (status === 'unavailable') f.state.receipt = null;
            const result = await cli(recordPath, configPath, alias);
            assert.equal(result.code, code, result.stdout + result.stderr);
            assert.equal(result.stderr, '');
            assert.equal(JSON.parse(result.stdout).status, status);
            assert.ok(!result.stdout.includes('test-rpc-only'));
            assert.ok(!result.stdout.includes(f.config.ipfsUrl));
            readOnly(f.state);
            for (const req of f.state.requests) assert.equal(req.auth,
                req.url === '/rpc' ? f.config.rpcAuthorization : f.config.ipfsAuthorization);
        }
        assert.equal(await readFile(recordPath, 'utf8'), recordText);
        assert.equal(await readFile(configPath, 'utf8'), configText);
        const missing = await cli(join(dir, 'missing'), configPath, alias);
        assert.equal(missing.code, 3);
        assert.equal(JSON.parse(missing.stdout).reason, 'input_unreadable');
        assert.ok(!missing.stdout.includes(dir));
        for (const path of [recordPath, configPath]) {
            for (const invalid of ['{invalid-json', Buffer.from([0xff])]) {
                await writeFile(path, invalid);
                const malformed = await cli(recordPath, configPath, alias);
                assert.equal(malformed.code, 2, malformed.stdout + malformed.stderr);
                assert.equal(JSON.parse(malformed.stdout).reason, 'invalid_input_json');
                assert.ok(!malformed.stdout.includes(dir));
            }
            await writeFile(path, path === recordPath ? recordText : configText);
        }
        await writeFile(recordPath, 'x'.repeat(65537));
        assert.equal((await cli(recordPath, configPath, alias)).code, 3);
        await assert.rejects(readEvidenceJson(dir));
    });
}

test('save publishes only complete verified snapshots at a new private filename', async t => {
    const f = await setup(t);
    const dir = await mkdtemp(join(tmpdir(), 'oya-evidence-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const record = join(dir, 'record'), config = join(dir, 'settings'), dest = join(dir, cid);
    await writeFile(record, JSON.stringify(f.record));
    await writeFile(config, JSON.stringify(f.config));
    async function check(code, reason, directory = dir, preload) {
        f.state.requests = [];
        const { stdout, stderr, code: actual } = await cli(record, config, false, ['--save', directory], dir, preload);
        assert.equal(actual, code, stdout + stderr);
        assert.equal(stderr, '');
        assert.ok(!stdout.includes(dir));
        const report = JSON.parse(stdout);
        assert.equal(report.reason, reason);
        if (reason === 'save_failed') {
            assert.equal(report.stage, 'save');
            assert.equal(report.checks.content, 'verified');
        }
        readOnly(f.state);
    }
    // Fail after a real partial write, before the file can be published.
    const failWrite = `import fs from 'node:fs/promises';
        import { syncBuiltinESMExports } from 'node:module';
        const open = fs.open;
        fs.open = async (...args) => {
            const file = await open(...args);
            if (args[1] === 'wx' && args[0].includes('/.ledger-save-')) file.writeFile = async bytes => {
                await file.write(bytes.subarray(0, 1)); throw new Error(args[0]);
            };
            return file;
        };
        syncBuiltinESMExports();`;
    await check(3, 'save_failed', dir, 'data:text/javascript,' + encodeURIComponent(failWrite));
    assert.deepEqual((await readdir(dir)).sort(), ['record', 'settings']);
    for (const target of ['file', 'directory']) {
        const failSync = `import fs from 'node:fs/promises';
            import { syncBuiltinESMExports } from 'node:module';
            const open = fs.open;
            fs.open = async (...args) => {
                const handle = await open(...args);
                if (${target === 'file' ? "args[1] === 'wx'" : `args[0] === ${JSON.stringify(dir)}`})
                    handle.sync = async () => { throw new Error('sync failed'); };
                return handle;
            };
            syncBuiltinESMExports();`;
        await check(3, 'save_failed', dir, 'data:text/javascript,' + encodeURIComponent(failSync));
        if (target === 'directory') {
            assert.deepEqual(await readFile(dest), content);
            await rm(dest);
        }
        assert.deepEqual((await readdir(dir)).sort(), ['record', 'settings']);
    }
    await check(0, 'snapshot_consistent');
    assert.deepEqual(await readFile(dest), content);
    assert.equal((await stat(dest)).mode & 0o777, 0o600);
    await check(3, 'save_failed');
    assert.deepEqual(await readFile(dest), content);
    await rm(dest);
    await symlink(join(dir, 'absent'), dest);
    await check(3, 'save_failed');
    await rm(dest);
    await check(3, 'save_failed', join(dir, 'missing'));
    setContent(f, Buffer.alloc(0), 0x70);
    await check(4, 'content_integrity_unsupported');
    assert.deepEqual((await readdir(dir)).sort(), ['record', 'settings']);
    f.record.contentSha256 = sha256(Buffer.alloc(0));
    await writeFile(record, JSON.stringify(f.record));
    await check(0, 'snapshot_consistent');
    const emptyDest = join(dir, f.state.cid);
    assert.deepEqual(await readFile(emptyDest), Buffer.alloc(0));
    await rm(emptyDest);
    f.state.content = content;
    await check(2, 'expected_content');
    f.state.receipt = null;
    await check(3, 'receipt_missing');
    assert.deepEqual((await readdir(dir)).sort(), ['record', 'settings']);
});

test('--save refuses a symlink or shared directory even when the CID is new', async t => {
    const f = await setup(t);
    const dir = await mkdtemp(join(tmpdir(), 'oya-evidence-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const record = join(dir, 'record'), config = join(dir, 'settings');
    await writeFile(record, JSON.stringify(f.record));
    await writeFile(config, JSON.stringify(f.config));
    const archive = await mkdtemp(join(dir, 'archive-'));
    const link = join(dir, 'link');
    await symlink(archive, link);
    async function checkRefusal(destination) {
        const { code, stdout, stderr } = await cli(record, config, false, ['--save', destination], dir);
        assert.equal(code, 3, stdout + stderr);
        const report = JSON.parse(stdout);
        assert.equal(report.stage, 'save');
        assert.equal(report.reason, 'save_failed');
        assert.equal(report.checks.content, 'verified');
        assert.deepEqual(await readdir(archive), []);
    }
    await checkRefusal(link);
    await chmod(archive, 0o750);
    await checkRefusal(archive);
});

test('bare --save creates cwd/oya-history and preserves a colliding CID file', async t => {
    const f = await setup(t);
    const cwd = await mkdtemp(join(tmpdir(), 'oya-evidence-'));
    t.after(() => rm(cwd, { recursive: true, force: true }));
    const inputs = await mkdtemp(join(cwd, 'inputs-'));
    const record = join(inputs, 'record'), config = join(inputs, 'settings');
    await writeFile(record, JSON.stringify(f.record));
    await writeFile(config, JSON.stringify(f.config));
    const run = () => cli(record, config, false, ['--save'], cwd);
    const first = await run();
    assert.equal(first.code, 0, first.stdout + first.stderr);
    const report = JSON.parse(first.stdout);
    assert.equal(report.cid, cid);
    const history = join(cwd, 'oya-history'), file = join(history, report.cid);
    assert.equal((await stat(history)).mode & 0o777, 0o700);
    assert.deepEqual(await readFile(file), content);
    await writeFile(file, 'keep existing');
    const second = await run();
    assert.equal(second.code, 3, second.stdout + second.stderr);
    assert.equal(JSON.parse(second.stdout).reason, 'save_failed');
    assert.equal(await readFile(file, 'utf8'), 'keep existing');
    assert.deepEqual(await readdir(history), [report.cid]);
});

test('a symlink runs the standalone verifier but importing it stays quiet', async t => {
    const dir = await mkdtemp(join(tmpdir(), 'oya-verifier-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const link = join(dir, 'verify.mjs');
    await symlink(join(runtime, 'src/verify-ledger.mjs'), link);
    const check = () => runNode([link, '--check-saved', cid, dir], dir);

    await writeFile(join(dir, cid), content);
    const match = await check();
    assert.equal(match.code, 0, match.stderr);
    assert.equal(JSON.parse(match.stdout).reason, 'saved_match');
    await rm(join(dir, cid));
    const missing = await check();
    assert.equal(missing.code, 3, missing.stderr || missing.stdout);
    assert.equal(JSON.parse(missing.stdout).reason, 'saved_unreadable');

    const importer = join(dir, 'importer.mjs');
    await writeFile(importer, "import './verify.mjs';\n");
    assert.deepEqual(await runNode([importer], dir), { code: 0, stdout: '', stderr: '' });
});

test('offline check compares only bounded regular files named by a trusted raw CID', async t => {
    const cwd = await mkdtemp(join(tmpdir(), 'oya-saved-'));
    t.after(() => rm(cwd, { recursive: true, force: true }));
    const history = join(cwd, 'oya-history');
    const offline = 'data:text/javascript,globalThis.fetch=()=>process.exit(99)';
    async function check(input, args, code, reason) {
        const result = await cli('--check-saved', input, false, args, cwd, offline);
        assert.equal(result.code, code, result.stdout + result.stderr);
        assert.equal(result.stderr, '');
        const report = JSON.parse(result.stdout);
        assert.equal(report.reason, reason);
        assert.equal(report.stage, 'saved_content');
        assert.ok(!result.stdout.includes(cwd));
    }
    await check(cid, [], 3, 'saved_unreadable');
    assert.deepEqual(await readdir(cwd), []);
    await mkdir(history);
    for (const bytes of [content, Buffer.alloc(0), Buffer.alloc(131072, 255)]) {
        const id = cidFor(bytes);
        await writeFile(join(history, id), bytes);
        await check(id, [], 0, 'saved_match');
    }
    const file = join(history, cid);
    await writeFile(file, Buffer.from(content).fill(2, 0, 1));
    await check(cid, [history], 2, 'cid_content');
    await writeFile(file, Buffer.alloc(131073));
    await check(cid, [], 3, 'saved_unreadable');
    await rm(file);
    await check(cid, [], 3, 'saved_unreadable');
    await writeFile(join(cwd, cid), content);
    await check(cid, [cwd], 0, 'saved_match');
    await symlink(join(cwd, cid), file);
    await check(cid, [], 3, 'saved_unreadable');
    await rm(file);
    execFileSync('mkfifo', [file]);
    await check(cid, [], 3, 'saved_unreadable');
    await symlink(cwd, join(cwd, 'alias'));
    await check(cid, ['alias/'], 3, 'saved_unreadable');
    await check(cidFor(content, 0x70), [], 4, 'content_integrity_unsupported');
    for (const invalid of ['../' + cid, cid.toUpperCase(), cid + 'a']) {
        await check(invalid, [], 2, 'invalid_cid');
    }
});

test('receiver verifies the expected author and reads the original publication without a job or network', async t => {
    const cwd = await mkdtemp(join(tmpdir(), 'oya-message-'));
    t.after(() => rm(cwd, { recursive: true, force: true }));
    const history = join(cwd, 'oya-history');
    await mkdir(history);
    const author = Wallet.createRandom();
    const text = 'Peer check:\n"received"\t\x1b';
    const message = { text, signer: author.address, signature: await author.signMessage(text) };
    const { cid } = await publishSignedMessage(message, {
        config: createIpfsConfig({ url: 'http://127.0.0.1:5001', headers: {}, timeoutMs: 1000, maxRetries: 0, retryDelayMs: 0 }),
        fetch: async (_url, request) => {
            const bytes = Buffer.from(await request.body.get('file').arrayBuffer());
            const cid = cidFor(bytes);
            await writeFile(join(history, cid), bytes);
            return { ok: true, status: 200, text: async () => JSON.stringify({ Hash: cid }) };
        },
    });
    const offline = 'data:text/javascript,globalThis.fetch=()=>process.exit(99)';
    async function check(id, args, code, reason) {
        const result = await cli('--check-message', id, false, args, cwd, offline);
        assert.equal(result.code, code, result.stdout + result.stderr);
        assert.equal(result.stderr, '');
        const report = JSON.parse(result.stdout);
        assert.equal(report.reason, reason);
        if (code) {
            assert.ok(!Object.hasOwn(report, 'text') && !Object.hasOwn(report, 'signer'));
            assert.ok(!result.stdout.includes('Peer check') && !result.stdout.includes(cwd));
        }
        return report;
    }
    assert.deepEqual(await check(cid, [author.address.toLowerCase()], 0, 'signed_message_match'),
        { stage: 'signed_message', cid, status: 'verified', reason: 'signed_message_match', signer: author.address.toLowerCase(), text });
    await check(cid, [other, history], 2, 'signer_identity');
    await check(cid, ['not-an-address'], 2, 'invalid_expected_author');
    for (const [bytes, reason] of [
        [JSON.stringify({ ...message, text: 'Edited after signing' }), 'invalid_signed_message'],
        [Buffer.from([0xff]), 'invalid_signed_message'],
        [JSON.stringify({ message }), 'invalid_signed_message'],
        [JSON.stringify(message, null, 2), 'publication_encoding'],
        ['{"text":"unsigned",' + JSON.stringify(message).slice(1), 'publication_encoding'],
    ]) {
        const id = cidFor(bytes);
        await writeFile(join(history, id), bytes);
        await check(id, [author.address, history], 2, reason);
    }
    await writeFile(join(history, cid), 'different bytes');
    await check(cid, [author.address], 2, 'cid_content');
    await rm(join(history, cid));
    await check(cid, [author.address], 3, 'saved_unreadable');
    await check(cidFor(content, 0x70), [author.address], 4, 'content_integrity_unsupported');
});

test('generic verifier imports no job, effectful processor, worker, signer, or secret loader', async () => {
    const source = await readFile(join(runtime, 'src/ledger-evidence.mjs'), 'utf8');
    assert.doesNotMatch(source, /from ['"]\..*(?:inbox|protocol|processor|worker|signer|secrets)/);
    assert.doesNotMatch(source, /process\.env|Wallet|signMessage|signTransaction|sendRawTransaction|\/v1\/|\/api\/v0\/(?:add|pin)/);
    const ignore = await readFile(join(runtime, '.dockerignore'), 'utf8');
    for (const module of ['ledger-evidence', 'verify-ledger', 'retain-range']) assert.ok(ignore.includes(`!src/${module}.mjs`));
});

test('single-block range retention retries only the missing record in a dense block', async t => {
    const { state, config } = await setup(t);
    const cwd = await mkdtemp(join(tmpdir(), 'retention-'));
    t.after(() => rm(cwd, { recursive: true, force: true }));
    const archive = join(cwd, 'history'), settings = join(cwd, 'settings.json');
    await mkdir(archive, { mode: 0o700 });
    await writeFile(settings, JSON.stringify(config));
    const bytes = Array.from({ length: 33 }, (_, i) => Buffer.from([0, i, 255]));
    const cids = bytes.map(b => cidFor(b));
    const [original] = state.receipt.logs;
    state.receipt.logs = cids.map((cid, i) => ({ ...original, ...encode(cid), logIndex: `0x${i.toString(16)}` }));
    const positions = cids.map((_, logIndex) => ({ transactionHash: txHash, logIndex }));
    const fetched = [];
    let lastAvailable = false;
    state.hook = (req, res, body) => {
        if (['eth_blockNumber', 'eth_getLogs'].includes(body?.method)) {
            res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: body.method === 'eth_getLogs' ? state.receipt.logs : '0x2' }));
            return true;
        }
        if (!req.url.startsWith('/api/v0/cat?arg=')) return false;
        const cid = req.url.split('=')[1];
        fetched.push(cid);
        const index = cids.indexOf(cid);
        if (index >= 0 && (index !== 32 || lastAvailable)) res.end(bytes[index]);
        else { res.writeHead(404); res.end(); }
        return true;
    };
    async function run(code, outcomes, contentCids) {
        state.requests.length = 0;
        const r = await runNode([join(runtime, 'src/retain-range.mjs'), '2', '2', settings, archive]);
        assert.equal(r.code, code, r.stderr || r.stdout);
        assert.deepEqual(JSON.parse(r.stdout), { from: 2, to: 2, complete: code === 0,
            results: positions.map((p, i) => ({ ...p, cid: cids[i], outcome: outcomes[i] })) });
        assert.deepEqual(fetched.splice(0), contentCids);
        assert.deepEqual(state.requests.filter(r => r.url === '/rpc').map(r => r.body.method),
            ['eth_chainId', 'eth_blockNumber', 'eth_getLogs', ...positions.flatMap(() => ['eth_chainId', 'eth_getTransactionReceipt', 'eth_getBlockByNumber'])]);
    }
    await run(2, [...Array(32).fill('saved'), 'http_failure'], cids);
    assert.deepEqual((await readdir(archive)).sort(), cids.slice(0, 32).sort());
    lastAvailable = true;
    await run(0, [...Array(32).fill('already_saved'), 'saved'], [cids[32]]);
    for (const [i, cid] of cids.entries()) assert.deepEqual(await readFile(join(archive, cid)), bytes[i]);
    await run(0, Array(33).fill('already_saved'), []);
});

test('range retention notices a Ledger log missing from discovery even when both logs name the same file', async t => {
    const { state, config } = await setup(t);
    const directory = await mkdtemp(join(tmpdir(), 'range-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const settings = join(directory, 'settings.json');
    await writeFile(settings, JSON.stringify(config));
    const [first] = state.receipt.logs;
    const second = { ...first, logIndex: '0xa' };
    state.receipt.logs.push({ ...first, address: other, logIndex: '0x8' },
        { ...first, topics: [id('Other()')], logIndex: '0x9' }, second);
    let discovered = [first];
    state.hook = (_req, res, body) => {
        if (!['eth_blockNumber', 'eth_getLogs'].includes(body?.method)) return false;
        res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: body.method === 'eth_getLogs' ? discovered : '0x2' }));
        return true;
    };
    async function run(code, outcomes, downloads) {
        state.requests.length = 0;
        const result = await runNode([join(runtime, 'src/retain-range.mjs'), '2', '2', settings, directory]);
        assert.equal(result.code, code, result.stderr || result.stdout);
        const report = JSON.parse(result.stdout);
        assert.equal(report.complete, code === 0);
        assert.deepEqual(report.results.map(row => [row.logIndex, row.outcome]), outcomes);
        assert.equal(state.requests.filter(r => r.url !== '/rpc').length, downloads);
        assert.equal(state.requests.filter(r => r.body?.method === 'eth_getTransactionReceipt').length, discovered.length);
    }
    await run(2, [[7, 'discovery_conflict']], 0);
    assert.deepEqual(await readdir(directory), ['settings.json']);
    discovered = [first, second];
    await run(0, [[7, 'saved'], [10, 'already_saved']], 1);
    discovered = [second];
    await run(2, [[10, 'discovery_conflict']], 0);
    assert.deepEqual(await readFile(join(directory, cid)), content);
    discovered = [first, { ...second, logIndex: '0xb' }];
    await run(2, [[7, 'discovery_conflict'], [11, 'log_missing']], 0);
    discovered = [first, { ...second }];
    second.removed = true;
    await run(2, [[7, 'discovery_conflict'], [10, 'ledger_event']], 0);

    // An incomplete transaction must not prevent saving another one in the same block.
    second.removed = false;
    const otherTx = `0x${'ef'.repeat(32)}`;
    state.block.transactions.push(otherTx);
    state.content = Buffer.from('independent message');
    state.cid = cidFor(state.content);
    const independent = { ...first, ...encode(state.cid), transactionHash: otherTx, transactionIndex: '0x1', logIndex: '0xb' };
    const receipt = { ...state.receipt, transactionHash: otherTx, transactionIndex: '0x1', logs: [independent] };
    const discovery = state.hook;
    state.hook = (req, res, body) => {
        if (body?.method !== 'eth_getTransactionReceipt' || body.params[0] !== otherTx) return discovery(req, res, body);
        res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: receipt }));
        return true;
    };
    discovered = [first, independent];
    await run(2, [[7, 'discovery_conflict'], [11, 'saved']], 1);
    assert.deepEqual(await readFile(join(directory, state.cid)), state.content);
});

test('range retention retries only missing content and preserves conflicting entries', async t => {
    const { state, config } = await setup(t);
    const directory = await mkdtemp(join(tmpdir(), 'range-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const settings = join(directory, 'settings.json');
    await writeFile(settings, JSON.stringify(config));
    const second = Buffer.from('second'), secondCid = cidFor(second);
    const [first] = state.receipt.logs;
    state.receipt.logs.push({ ...first, ...encode(secondCid), logIndex: '0x8' });
    let logs = state.receipt.logs, secondBody;
    const fetches = [];
    state.hook = (req, res, body) => {
        if (req.url.startsWith('/api/v0/cat?')) {
            fetches.push(req.url.split('=')[1]);
            if (fetches.at(-1) !== secondCid) return false;
            if (!secondBody) res.writeHead(404);
            res.end(secondBody);
        } else if (['eth_blockNumber', 'eth_getLogs'].includes(body.method)) {
            res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: body.method === 'eth_getLogs' ? logs : '0x3' }));
        } else return false;
        return true;
    };
    async function run(from = '2', to = '2', code = 0, dir = directory) {
        const args = [join(runtime, 'src/retain-range.mjs'), from, to, settings, dir];
        const result = await runNode(args);
        assert.equal(result.code, code, result.stderr || result.stdout);
        if (code === 1) { assert.equal(result.stdout, ''); return; }
        const report = JSON.parse(result.stdout);
        assert.equal(report.complete, code === 0);
        return report.results;
    }
    const inRange = (firstOutcome, secondOutcome) => [
        { transactionHash: txHash, logIndex: 7, cid, outcome: firstOutcome },
        { transactionHash: txHash, logIndex: 8, cid: secondCid, outcome: secondOutcome },
    ];
    const oversized = Buffer.alloc(128 * 1024 + 1);
    await writeFile(join(directory, cid), oversized);
    await symlink(join(directory, 'missing'), join(directory, secondCid));
    assert.deepEqual(await run('2', '2', 2), inRange('saved_unreadable', 'saved_unreadable'));
    assert.deepEqual(fetches, []);
    assert.deepEqual(await readFile(join(directory, cid)), oversized);
    await rm(join(directory, cid));
    await rm(join(directory, secondCid));

    assert.deepEqual(await run('2', '2', 2), inRange('saved', 'http_failure'));
    assert.deepEqual(await readFile(join(directory, cid)), content);
    assert.deepEqual(fetches.splice(0), [cid, secondCid]);
    state.block.transactions = [`0x${'ef'.repeat(32)}`, txHash];
    assert.deepEqual(await run('2', '2', 2), [7, 8].map(logIndex =>
        ({ transactionHash: txHash, logIndex, outcome: 'block_transaction' })));
    assert.deepEqual(fetches, []);
    assert.deepEqual(await readFile(join(directory, cid)), content);
    state.block.transactions = [txHash];
    secondBody = content;
    assert.deepEqual(await run('2', '2', 2), inRange('already_saved', 'cid_content'));
    assert.deepEqual(fetches.splice(0), [secondCid]);
    await assert.rejects(stat(join(directory, secondCid)), { code: 'ENOENT' });
    secondBody = second;
    assert.deepEqual(await run(), inRange('already_saved', 'saved'));
    assert.deepEqual(await readFile(join(directory, secondCid)), second);
    assert.deepEqual(fetches.splice(0), [secondCid]);
    await writeFile(join(directory, cid), 'conflict');
    assert.deepEqual(await run('2', '2', 2), inRange('saved_conflict', 'already_saved'));
    assert.equal(await readFile(join(directory, cid), 'utf8'), 'conflict');
    logs = [{ ...first, blockNumber: '0x3' }];
    assert.deepEqual(await run('3', '3', 2), [{ transactionHash: txHash, logIndex: 7, outcome: 'outside_range' }]);
    logs = [first];
    const block = state.block;
    state.block = { ...block, hash: `0x${'ef'.repeat(32)}` };
    assert.deepEqual(await run('2', '2', 2), [{ transactionHash: txHash, logIndex: 7, outcome: 'block_identity' }]);
    state.block = block;
    logs = Array.from({ length: 33 }, (_, i) => ({ ...first, logIndex: `0x${i.toString(16)}` }));
    const before = state.requests.length;
    await run('2', '3', 1);
    assert.equal(state.requests.length - before, 3);
    assert.deepEqual(fetches, []);
    logs = [];
    assert.deepEqual(await run(), []);
    const alias = join(directory, 'alias');
    await symlink(directory, alias);
    await run('2', '2', 1, alias);
});
