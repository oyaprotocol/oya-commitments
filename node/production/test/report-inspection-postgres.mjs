import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { copyFile, cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { digest } from '../src/inbox/protocol.mjs';
import { evidenceAuthorization, evidencePath } from '../src/inbox/evidence.mjs';
import { openReportSlot, readReportSlot } from '../src/mycelium/report-slot.mjs';
import { killWriter, setupReportWriter } from './report-writer-postgres.mjs';

const execute = promisify(execFile);
const json = (path, value) => writeFile(path, JSON.stringify(value), { mode: 0o600 });
const counts = list => Object.fromEntries([...new Set(list)].map(key => [key, list.filter(v => v === key).length]));
const readMethods = ['eth_chainId', 'eth_getTransactionReceipt', 'eth_getBlockByNumber'];
const minedFailure = 'The original report transaction failed in the checked block. It did not publish this report.';

// Count incoming requests, including rejected ones. Forward reads to the same fixture that mined the writer's call.
async function meter(t, f, hash, cid, calls) {
    const server = createServer(async (req, res) => {
        const call = { op: 'unexpected' }; calls.push(call);
        try {
            assert.ok(req.method === 'POST' && req.headers.authorization === undefined);
            const chunks = []; for await (const chunk of req) chunks.push(chunk);
            const body = Buffer.concat(chunks);
            if (req.url === '/rpc') {
                const q = JSON.parse(body); assert.ok(readMethods.includes(q.method)); call.op = q.method;
                if (q.method === 'eth_getTransactionReceipt') assert.deepEqual(q.params, [hash]);
            } else { assert.equal(req.url, '/api/v0/cat?arg=' + cid); call.op = 'cat'; }
            const reply = await fetch(f.settings.ipfsUrl + req.url, { method: 'POST', body, redirect: 'error' });
            const bytes = Buffer.from(await reply.arrayBuffer()); res.writeHead(call.status = reply.status); res.end(bytes);
        } catch { res.writeHead(call.status = 400); res.end(); }
    });
    server.listen(0, '127.0.0.1'); await once(server, 'listening');
    t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
    return `http://127.0.0.1:${server.address().port}`;
}

export function reportInspectionCase(t, harness, legacy = false) {
    return t.test('installed keyless worker inspects the original report without claiming its queued self-job' + (legacy ? ' (legacy)' : ''), async t => {
        const setup = await setupReportWriter(t, harness, undefined, { legacy }), { f, execution, store, service, roster, day, cid, backup: old } = setup;
        const { reporter } = f, { chainId, ledgerContract, nodeAddress } = execution, { target } = store.config;
        const root = await mkdtemp(join(await realpath(tmpdir()), 'report-inspection-')), app = join(root, 'app');
        t.after(() => rm(root, { recursive: true, force: true }));
        const home = await realpath(setup.root), directory = join(home, 'journal'), reader = join(root, 'reader'), saved = join(reader, 'saved');
        for (const path of [saved, join(app, 'peers')]) await mkdir(path, { recursive: true, mode: 0o700 });
        // Mirror the image's /app using the lockfile installation, not a checkout symlink or a replacement entry module.
        for (const name of ['package.json', 'package-lock.json', 'src', 'node_modules']) {
            await cp(new URL('../' + name, import.meta.url), join(app, name), { recursive: true, dereference: true });
        }
        await json(join(app, 'peers/testnet-directory.json'), roster);
        const db = join(directory, 'days.sqlite'), signed = join(home, 'signed.sqlite');
        await rm(join(directory, 'reports', day + '.json'));
        const frozen = Buffer.from(setup.frozen);
        assert.equal(frozen.at(-1), 10); assert.equal(f.bytes.size, 0);
        const { hash, signs } = await killWriter(t, setup, 'broadcast-reply');
        assert.deepEqual([signs, f.broadcasts.length, f.broadcasts[0].hash], [1, 1, hash]);
        const { report: original } = await readReportSlot(store, execution, day), receipt = f.receipts.get(hash), logIndex = 7;
        assert.equal(original.completed, false); assert.equal(original.transaction.transactionHash, hash);
        receipt.logs[0].logIndex = '0x' + logIndex.toString(16); // Block-global position, not the array index.
        const block = f.blocks.get(receipt.blockNumber);
        block.transactions.unshift('0x' + '01'.repeat(32));
        receipt.transactionIndex = receipt.logs[0].transactionIndex = '0x1';
        const calls = [], inbox = [], url = await meter(t, f, hash, cid, calls), settings = { rpcUrl: url + '/rpc', ipfsUrl: url };
        const badToken = randomBytes(32).toString('base64url');
        service.server.prependListener('request', (req, res) => {
            const path = req.url === evidencePath + '/api/v0/cat?arg=' + cid ? 'hosted-read' :
                /^\/v1\/(worker\/(claim|report|inspect|checkpoint|complete|retry|renew)|jobs|status)$/.test(req.url) ? req.url : 'other';
            const call = { op: `${req.method} ${path}` }; inbox.push(call); res.once('finish', () => { call.status = res.statusCode; });
        });
        // An ordinary health listener on this port would collide with the live inbox.
        const nodeConfig = { mode: 'ledger', chainId, ledgerContract, port: service.server.address().port,
            allowedSigners: [nodeAddress], rpcUrl: url + '/unused-writer-rpc', ipfsUrl: url + '/unused-writer-ipfs' };
        await json(join(home, 'node.json'), nodeConfig);
        await json(join(home, 'worker.json'), { target, url: service.url }); await json(join(home, 'worker-secrets.json'), { workerToken: service.workerToken });
        await json(join(home, 'evidence.json'), { rpcUrl: settings.rpcUrl });
        await json(join(reader, 'evidence.json'), { chainId, ledgerContract, ...settings });
        const rows = async () => digest((await store.pool.query('SELECT to_jsonb(r) FROM oya_mycelium_reports r WHERE target=$1 ORDER BY reservation_id', [target])).rows);
        const run = async (label, cwd, script, args, restrictFiles = true) => {
            inbox.length = calls.length = 0; const before = await rows(), local = cwd === home ? await readFile(db) : null;
            const access = local && restrictFiles ? ['--permission', `--allow-fs-read=${app}`, `--allow-fs-read=${home}`] : [];
            let result;
            try { result = { ...await execute(process.execPath, [...access, join(app, 'src', script), ...args], {
                cwd, env: { HOME: cwd, TMPDIR: cwd }, timeout: 12000, killSignal: 'SIGKILL', maxBuffer: 65536 }), code: 0 }; }
            catch (e) { if (!Number.isInteger(e.code) || e.signal) throw new Error('Fixture command did not exit normally: ' + label); result = e; }
            const output = result.stdout + result.stderr;
            for (const secret of [service.workerToken, evidenceAuthorization(service.workerToken, target), badToken,
                reporter.privateKey, original.transaction.rawTransaction]) assert.ok(!output.includes(secret), 'credential or signed bytes in output');
            const queue = await store.inspect(), claims = inbox.filter(c => c.op === 'POST /v1/worker/claim').length;
            const failure = result.stderr.includes(minedFailure) ? minedFailure : result.stderr.match(/Cannot (?:match the signed report checkpoints|verify the exact frozen report content|verify the original direct Ledger receipt, event and block)\./)?.[0];
            t.diagnostic(JSON.stringify({ label, exit: result.code, failure: failure ?? result.stderr.match(/ERR_[A-Z_]+|EACCES|ENOENT|Cannot inspect the Mycelium report|evidence JSON|Usage: worker/)?.[0], inbox: counts(inbox.map(c => `${c.op} ${c.status}`)), claims,
                reads: counts(calls.map(c => `${c.op} ${c.status}`)), queuedAttempts: queue.head?.attempts }));
            assert.deepEqual([claims, queue.queued.ready, queue.head?.attempts], [0, 1, 0]); assert.equal(await rows(), before);
            if (local) assert.ok(local.equals(await readFile(db)), 'inspection changed the SQLite journal');
            assert.ok(calls.every(c => [...readMethods, 'cat'].includes(c.op) && (c.status === 200 || c.status === 404)));
            return result;
        };
        const inspect = (label, requested, restrictFiles) => run(label, home, 'inbox/worker.mjs',
            ['--check-mycelium-report', 'node.json', 'worker.json', 'worker-secrets.json', directory,
                join(home, 'evidence.json'), nodeAddress, requested], restrictFiles);
        const check = async (label, stage, { inboxCompleted = false, failedInBlock = false, restrictFiles = true, requested = day } = {}) => {
            const r = await inspect(label, requested, restrictFiles);
            assert.deepEqual(inbox, label === 'interrupted SQLite' ? [] : [{ op: 'POST /v1/worker/report', status: label === 'bad token' ? 401 : 200 }]);
            const steps = [...readMethods, 'cat'];
            assert.deepEqual(calls.map(c => c.op), stage ? steps.slice(0, steps.indexOf(stage) + 1) : []);
            if (stage === 'cat') assert.equal(calls.at(-1).status, label === 'missing bytes' ? 404 : 200);
            if (['pending', 'completed', 'completed under a lower fee cap'].includes(label)) {
                assert.equal(r.code, 0); const result = JSON.parse(r.stdout);
                assert.deepEqual(result, { status: 'verified', day, transactionHash: hash, logIndex, nodeAddress, cid, contentBytes: frozen.length, inboxCompleted }); return result;
            }
            assert.equal(r.code, 1, label); assert.equal(r.stdout, '');
            assert.equal(r.stderr.split('\n').includes(minedFailure), failedInBlock, label);
            if (failedInBlock) return;
            assert.match(r.stderr, !stage ? /Cannot match the signed report checkpoints/ : stage === 'cat' ? /Cannot verify the exact frozen report content/ : /Cannot verify the original direct Ledger receipt/);
        };
        const hosted = await inspect('pending through hosted inbox', day);
        assert.equal(hosted.code, 0);
        assert.deepEqual(inbox, [{ op: 'POST /v1/worker/report', status: 200 }, { op: 'POST hosted-read', status: 200 }]);
        assert.deepEqual(calls.map(c => c.op), readMethods);
        // Repeat through the metered custom reader for the missing and damaged content cases.
        await json(join(home, 'evidence.json'), { ...settings, useHostedIpfs: false });
        const position = await check('pending', 'cat');
        assert.deepEqual(JSON.parse(hosted.stdout), position);
        await json(join(reader, 'position.json'), { transactionHash: position.transactionHash, logIndex: position.logIndex, nodeAddress });
        const failed = { ...receipt, status: '0x0', logs: [] };
        f.receipts.set(hash, failed);
        await check('different day, earlier failure', undefined, { requested: new Date(Date.parse(day) + 86400_000).toISOString().slice(0, 10) });
        await check('failed in block, reservation pending', 'eth_getBlockByNumber', { failedInBlock: true });
        f.receipts.set(hash, receipt);
        await openReportSlot(store, execution, day, cid).complete({ status: 'logged', cid, transactionHash: hash });
        await check('completed', 'cat', { inboxCompleted: true });
        assert.ok(f.broadcasts[0].maxFeePerGas > 1n);
        await json(join(home, 'node.json'), { ...nodeConfig, maxFeePerGasWei: '1' });
        await check('completed under a lower fee cap', 'cat', { inboxCompleted: true });
        const pinned = f.bytes.get(cid); f.bytes.delete(cid); await check('missing bytes', 'cat');
        f.bytes.set(cid, pinned.subarray(0, -1)); await check('missing final newline', 'cat'); f.bytes.set(cid, pinned);
        f.receipts.delete(hash); await check('missing original receipt', 'eth_getTransactionReceipt');
        f.receipts.set(hash, failed); await check('failed in block, inbox completed', 'eth_getBlockByNumber', { failedInBlock: true });
        f.blocks.set(receipt.blockNumber, { ...block, transactions: [hash] });
        await check('failed receipt, transaction absent at index', 'eth_getBlockByNumber');
        f.blocks.set(receipt.blockNumber, { ...block, hash: '0x' + 'ab'.repeat(32) });
        await check('failed receipt, displaced block', 'eth_getBlockByNumber'); f.blocks.set(receipt.blockNumber, block);
        f.receipts.set(hash, { ...failed, logs: receipt.logs }); await check('failed receipt with logs', 'eth_getTransactionReceipt');
        f.receipts.set(hash, { ...failed, to: nodeAddress }); await check('failed receipt for different recipient', 'eth_getTransactionReceipt');
        f.receipts.set(hash, { ...receipt, to: nodeAddress }); await check('wrong direct recipient', 'eth_getTransactionReceipt');
        f.receipts.set(hash, { ...receipt, logs: [...receipt.logs, { ...receipt.logs[0], logIndex: '0x8' }] }); await check('ambiguous event', 'eth_getTransactionReceipt');
        f.receipts.set(hash, receipt);
        f.blocks.set(receipt.blockNumber, { ...block, hash: '0x' + 'ff'.repeat(32) });
        await check('changed block', 'eth_getBlockByNumber'); f.blocks.set(receipt.blockNumber, block);
        await json(join(home, 'worker-secrets.json'), { workerToken: badToken }); await check('bad token');
        await json(join(home, 'worker-secrets.json'), { workerToken: service.workerToken });
        await copyFile(db, signed); await copyFile(old, db); await check('stale SQLite');
        await store.pool.query('DELETE FROM oya_mycelium_reports WHERE target=$1', [target]); await check('paired unsigned restore');
        await copyFile(signed, db); await check('missing inbox attempt');
        // Kill a fixture writer after pages spill but before commit. The inspector must preserve both files.
        const crash = spawnSync(process.execPath, ['-e', `const db = new (require('node:sqlite').DatabaseSync)(process.argv[1]);
            db.exec('PRAGMA synchronous=FULL; PRAGMA cache_size=2; BEGIN IMMEDIATE; CREATE TABLE spill(b); INSERT INTO spill VALUES(zeroblob(262144))');
            process.kill(process.pid, 'SIGKILL');`, db], { timeout: 5000 });
        assert.equal(crash.signal, 'SIGKILL');
        const rollback = await readFile(db + '-journal');
        assert.equal(rollback.subarray(0, 8).toString('hex'), 'd9d505f920a163d7');
        for (const restrictFiles of [false, true]) {
            await check('interrupted SQLite', undefined, { restrictFiles });
            assert.deepEqual(await readFile(db + '-journal'), rollback);
        }
        // Node's permission model disables fsync in the save CLI. Remove the author installation and both backups first.
        await rm(home, { recursive: true }); // Includes both backups.
        const exportRun = await run('position-only reader', reader, 'verify-ledger.mjs', ['position.json', 'evidence.json', '--save', saved]);
        assert.deepEqual(calls.map(c => c.op), [...readMethods, 'cat']);
        assert.deepEqual(inbox, []); assert.equal(exportRun.code, 0); const exported = JSON.parse(exportRun.stdout);
        assert.deepEqual([exported.status, exported.checks.cidBinding, exported.cid, exported.logIndex], ['verified', 'verified', cid, logIndex]);
        const bytes = await readFile(join(saved, exported.cid)); assert.ok(bytes.equals(frozen), 'CID-named file differs from frozen SQLite bytes');
        t.diagnostic(JSON.stringify({ phase: 'readback', ...position, savedSha256: createHash('sha256').update(bytes).digest('hex'), lastByte: bytes.at(-1) }));
    });
}
