// Disposable test services. The observer uses HTTP; signers and publishers use the
// production code with an IPFS/RPC transport backed entirely by the maps below.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { Interface, Transaction, Wallet, id } from 'ethers';
import { signJob } from '../../src/inbox/protocol.mjs';
import { receiptBlockCid } from '../../src/retrieval-attestation.mjs';
import { createInboxServer } from '../../src/inbox/http.mjs';
import { processWork } from '../../src/inbox/processor.mjs';
import { createLocalSigner } from '../../src/signer.mjs';

const abi = new Interface([
    'function log(string cid)', 'event Log(address indexed node,bytes32 indexed cidKeccak256Hash,string cid)',
]);
const json = value => new Response(JSON.stringify(value));
const qty = n => '0x' + n.toString(16);
async function listen(t, server) {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
    return `http://127.0.0.1:${server.address().port}`;
}

export async function services(t, { chainId = 31337, ledgerContract: ledger = '0x' + '11'.repeat(20), remote = false } = {}) {
    const reporter = Wallet.createRandom();
    const bytes = new Map(), receipts = new Map(), blocks = new Map(), broadcasts = [];
    blocks.set('pending', { baseFeePerGas: '0x1', gasLimit: '0x1c9c380' });
    const clock = { ms: Date.UTC(2030, 0, 12, 10) };
    function rpc(method, params) {
        switch (method) {
        case 'eth_chainId': return qty(chainId);
        case 'eth_getCode': return '0x6000';
        case 'eth_getBalance': return '0xde0b6b3a7640000';
        case 'eth_estimateGas': return '0x8000';
        case 'eth_maxPriorityFeePerGas': return '0x1';
        case 'eth_getTransactionCount': return qty(broadcasts.filter(tx => tx.from.toLowerCase() === params[0].toLowerCase()).length);
        case 'eth_getBlockByNumber': return blocks.get(params[0] === 'latest' ? 'pending' : params[0]) ?? null;
        case 'eth_getTransactionReceipt': return receipts.get(params[0]) ?? null;
        case 'eth_sendRawTransaction': {
            const tx = Transaction.from(params[0]);
            assert.equal(tx.chainId, BigInt(chainId)); assert.equal(tx.to, ledger);
            const [cid] = abi.decodeFunctionData('log', tx.data);
            assert.ok(bytes.has(cid));
            broadcasts.push(tx);
            const blockNumber = qty(broadcasts.length), blockHash = id('fixture block ' + blockNumber);
            blocks.set(blockNumber, { number: blockNumber, hash: blockHash, transactions: [tx.hash], timestamp: qty(Math.floor(clock.ms / 1000)) });
            const coords = { transactionHash: tx.hash, blockNumber, blockHash, transactionIndex: '0x0' };
            receipts.set(tx.hash, { ...coords, from: tx.from, to: ledger, contractAddress: null, status: '0x1', gasUsed: '0x8000',
                cumulativeGasUsed: '0x8000', logsBloom: '0x' + '00'.repeat(256), logs: [{ ...coords, address: ledger,
                    logIndex: '0x0', removed: false, ...abi.encodeEventLog(abi.getEvent('Log'), [tx.from, id(cid), cid]) }] });
            return tx.hash;
        }
        default: throw new Error('Unexpected fixture RPC method: ' + method);
        }
    }
    const url = await listen(t, createServer(async (req, res) => {
        try {
            const u = new URL(req.url, 'http://localhost');
            if (u.pathname === '/api/v0/cat') {
                const content = bytes.get(u.searchParams.get('arg'));
                if (!content) res.writeHead(404);
                res.end(content); return;
            }
            assert.equal(u.pathname, '/rpc');
            const chunks = []; for await (const chunk of req) chunks.push(chunk);
            const q = JSON.parse(Buffer.concat(chunks));
            assert.ok(['eth_chainId', 'eth_getBlockByNumber', 'eth_getTransactionReceipt'].includes(q.method));
            res.end(JSON.stringify({ jsonrpc: '2.0', id: q.id, result: rpc(q.method, q.params) }));
        } catch { res.writeHead(400); res.end(); }
    }));
    const config = { mode: 'ledger', chainId, ledgerContract: ledger, receiptTimeoutMs: 3000, pollIntervalMs: 5,
        maxTextBytes: 8192, limits: { gasLimit: 200000n, feePerGas: 30_000_000_000n },
        rpc: { url: url + '/rpc', headers: {}, timeoutMs: 1500, maxRetries: 0, retryDelayMs: 0 },
        ipfs: { url, headers: {}, timeoutMs: 1500, maxRetries: 0, retryDelayMs: 0 } };
    async function transport(endpoint, req) {
        if (endpoint.startsWith(url + '/api/v0/add?')) {
            const data = Buffer.from(await req.body.get('file').arrayBuffer()), cid = receiptBlockCid(data);
            bytes.set(cid, data); return json({ Hash: cid });
        }
        assert.equal(endpoint, config.rpc.url);
        const q = JSON.parse(req.body);
        return json({ jsonrpc: '2.0', id: q.id, result: rpc(q.method, q.params) });
    }
    const nodes = [], jobs = new Map(), submissions = [], polls = [];
    const targets = {};
    for (const role of remote ? ['correct', 'remote', 'wrong'] : ['correct', 'ipfs', 'wrong']) {
        const wallet = role === 'correct' ? reporter : Wallet.createRandom();
        targets[role] = wallet.address.toLowerCase();
        const target = role === 'ipfs' ? targets[role] : `local-${role}`;
        const execution = role === 'ipfs' ? { mode: 'ipfs' } : { mode: 'ledger', nodeAddress: targets[role] };
        const signer = createLocalSigner(wallet.privateKey);
        const store = {
            async enqueue(job) {
                assert.ok(!jobs.has(job.requestId), 'a saved request must not be submitted twice');
                submissions.push(job.requestId);
                // The third receiver logs a genuine, separately signed message, not this signal.
                const published = role === 'wrong' ? await signJob(reporter, targets[role], 'Another signed message') : job;
                const result = await processWork({ work: { job: published, requestId: published.requestId, checkpoint: {} },
                    config: { ...config, mode: execution.mode },
                    target, allowedSigners: [reporter.address], signer, save: async () => {}, fetch: transport });
                jobs.set(job.requestId, { job, result });
                return { requestId: job.requestId, status: 'queued' };
            },
            async status(job) {
                polls.push(job.requestId);
                assert.deepEqual(job, jobs.get(job.requestId).job);
                return { requestId: job.requestId, ...jobs.get(job.requestId).result };
            },
        };
        const origin = await listen(t, createInboxServer({ config: { target, execution, allowedSigners: [reporter.address] }, store }));
        nodes.push({ nodeAddress: wallet.address, url: origin + '/v1/jobs',
            ...(role === 'correct' ? { mycelium: true } : {}) });
    }
    return { reporter, nodes, targets, jobs, submissions, polls, bytes, blocks, receipts, broadcasts, config, clock, transport,
        settings: { chainId: config.chainId, ledgerContract: ledger, rpcUrl: config.rpc.url, ipfsUrl: url,
            timeoutMs: 3000, requestTimeoutMs: 1500 } };
}
