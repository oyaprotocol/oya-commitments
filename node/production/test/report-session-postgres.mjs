import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, cp, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { encodeLedgerCall } from '@oyaprotocol/ethereum';
import { processWork } from '../src/inbox/processor.mjs';
import { evidenceAuthorization, evidencePath } from '../src/inbox/evidence.mjs';
import { runOne } from '../src/inbox/worker.mjs';
import { verifyLedgerSnapshot } from '../src/ledger-evidence.mjs';
import { SEPOLIA_DEFAULTS } from '../src/defaults.mjs';
import { digest, signJob } from '../src/inbox/protocol.mjs';
import { openDayJournal } from '../src/mycelium/journal.mjs';
import { openReportSlot } from '../src/mycelium/report-slot.mjs';
import { logFrozenReport } from '../src/mycelium/report-writer.mjs';
import { receiptBlockCid } from '../src/retrieval-attestation.mjs';
import { createLocalSigner } from '../src/signer.mjs';
import { setupReportWriter } from './report-writer-postgres.mjs';

const json = (path, value) => writeFile(path, JSON.stringify(value), { mode: 0o600 });
const readRoutes = ['/v1/worker/inspect', '/v1/worker/report'];

// The test supervisor, not the worker, creates the fresh account and knows every transaction
// it signs. Its database is never included in the installation or restored with either store.
async function installation(t, harness, options) {
    const s = await setupReportWriter(t, harness, SEPOLIA_DEFAULTS, options), { target } = s.writer;
    const app = join(s.root, 'app'), origin = s.service.url, { nodeAddress } = s.execution;
    await mkdir(join(app, 'peers'), { recursive: true });
    for (const name of ['package.json', 'package-lock.json', 'src', 'node_modules']) {
        await cp(new URL('../' + name, import.meta.url), join(app, name), { recursive: true, dereference: true });
    }
    await copyFile(new URL('./fixtures/report-session-child.mjs', import.meta.url), join(app, 'launch.mjs'));
    await json(join(app, 'peers/testnet-directory.json'), s.roster);
    const url = s.f.config.ipfs.url;
    await json(join(s.root, 'worker.json'), { target, url: origin });
    await json(join(s.root, 'worker-secrets.json'), { workerToken: s.service.workerToken });
    await json(join(s.root, 'evidence.json'), { ipfsUrl: url, rpcUrl: url + '/rpc' });
    const originals = (await s.store.pool.query('SELECT to_jsonb(j) AS job FROM oya_inbox_jobs j WHERE target=$1', [target])).rows;
    assert.equal(originals.length, 1); assert.equal(await s.report(), null);
    async function restorePair() {
        await copyFile(s.backup, s.path);
        await s.store.locked(async db => {
            await db.query('UPDATE oya_inbox_targets SET claim_revision=0 WHERE target=$1', [target]);
            await db.query('DELETE FROM oya_mycelium_reports WHERE target=$1', [target]);
            await db.query('DELETE FROM oya_inbox_jobs WHERE target=$1', [target]);
            await db.query('INSERT INTO oya_inbox_jobs SELECT * FROM jsonb_populate_recordset(null::oya_inbox_jobs,$1)',
                [JSON.stringify(originals.map(r => r.job))]);
        });
    }
    const custody = await mkdtemp(join(tmpdir(), 'session-custodian-')), file = join(custody, 'history.sqlite');
    t.after(() => rm(custody, { recursive: true, force: true }));
    function external(fn) {
        const db = new DatabaseSync(file);
        try { db.exec('PRAGMA synchronous=EXTRA; PRAGMA fullfsync=ON'); return fn(db); } finally { db.close(); }
    }
    external(db => db.exec(`CREATE TABLE history(id INTEGER PRIMARY KEY, hash TEXT);
        CREATE TABLE grant_once(id INTEGER PRIMARY KEY, scope TEXT NOT NULL UNIQUE, revision INTEGER NOT NULL, spent TEXT);`));
    const scope = { kind: 'mycelium-report-only-v1', execution: s.execution, origin, target, day: s.day, cid: s.cid, previous: null };
    // Each distinct grant pins the test custodian's expected revision; never adopt one from a restore.
    const issue = (expected = scope, revision = 0) => external(db => db.prepare('INSERT INTO grant_once(scope,revision) VALUES(?,?)').run(digest(expected), revision));
    const snapshot = () => external(db => ({ grant: db.prepare('SELECT * FROM grant_once ORDER BY id DESC LIMIT 1').get(), history: db.prepare('SELECT * FROM history ORDER BY id').all() }));
    const signer = createLocalSigner(s.f.reporter.privateKey);
    async function sign(tx) {
        const id = external(db => db.prepare('INSERT INTO history(hash) VALUES(NULL)').run().lastInsertRowid);
        const signed = await signer.signTransaction(tx);
        external(db => db.prepare('UPDATE history SET hash=? WHERE id=?').run(signed.transactionHash, id));
        return signed;
    }
    const routes = []; let fault;
    s.service.server.prependListener('request', (req, res) => {
        routes.push(req.url);
        if (fault === req.url) res.end = () => { res.destroy(); return res; }; // commit happened; downstream reply is lost
    });
    async function launch(label, { day = s.day, exit = 1, signs = 0, broadcasts = 0, attempts = 0, ackFault, afterSpend } = {}) {
        await json(join(s.root, 'node.json'), { mode: 'ledger', allowedSigners: [nodeAddress], ipfsUrl: url, rpcUrl: url + '/rpc',
            maxFeePerGasWei: s.f.config.limits.feePerGas.toString() });
        routes.length = s.traffic.length = 0;
        const before = s.f.broadcasts.length, calls = [];
        const child = fork(join(app, 'launch.mjs'), [day, nodeAddress], { cwd: s.root, silent: true, execArgv: [],
            serialization: 'advanced', env: { HOME: s.root, TMPDIR: s.root } });
        const closed = once(child, 'close'); let output = '', active, handlerError;
        for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output += chunk; });
        const timeout = setTimeout(() => child.kill('SIGKILL'), 15000);
        child.on('message', async ({ op, value }) => {
            try {
                calls.push(op);
                if (op === 'spend') {
                    assert.deepEqual(s.traffic, []);
                    assert.deepEqual(routes.filter(path => !readRoutes.includes(path)), []);
                    const { challenge } = value, binding = digest(value.scope);
                    const { changes } = external(db => db.prepare(`UPDATE grant_once SET spent=? WHERE id=(SELECT max(id) FROM grant_once) AND scope=?
                        AND spent IS NULL AND revision=(SELECT count(*) FROM history)`).run(challenge, binding));
                    if (!changes) { child.send({ refused: true }); return; }
                    await afterSpend?.();
                    active = { challenge, cid: value.scope.cid };
                    if (ackFault === 'lost') { child.kill('SIGKILL'); return; }
                    child.send({ ok: { spent: ackFault === 'stale' ? 'old-launch' : challenge, scope: binding } });
                } else {
                    assert.equal(op, 'sign'); assert.equal(active.challenge, snapshot().grant.spent);
                    assert.deepEqual(calls, ['spend', 'sign']);
                    assert.equal(value.chainId, s.execution.chainId); assert.equal(value.to.toLowerCase(), s.execution.ledgerContract);
                    assert.equal(value.value, 0n); assert.equal(value.data, encodeLedgerCall(active.cid));
                    assert.ok(value.gasLimit <= s.f.config.limits.gasLimit && value.maxFeePerGas <= s.f.config.limits.feePerGas);
                    const signed = await sign(value);
                    if (ackFault === 'signature reply lost') { child.kill('SIGKILL'); return; }
                    const prior = ackFault === 'previous signature reply' ? s.f.broadcasts[0] : null;
                    child.send({ ok: prior ? { rawTransaction: prior.serialized, transactionHash: prior.hash } : signed });
                }
            } catch (e) { handlerError = e; child.kill('SIGKILL'); }
        });
        const status = await closed.finally(() => clearTimeout(timeout));
        assert.ifError(handlerError);
        assert.ok(!output.includes(s.f.reporter.privateKey) && !output.includes(s.service.workerToken));
        assert.ok(!output.includes(evidenceAuthorization(s.service.workerToken, target)));
        const seen = { signs: calls.filter(op => op === 'sign').length, claims: routes.filter(p => p.endsWith('/claim') || p.endsWith('/claim-job')).length,
            broadcasts: s.f.broadcasts.length - before, attempts: (await s.store.status(s.job)).attempts };
        t.diagnostic(JSON.stringify({ label, status, calls, traffic: s.traffic, routes, ...seen }));
        assert.deepEqual(status, ['lost', 'signature reply lost'].includes(ackFault) ? [null, 'SIGKILL'] : [exit, null], label);
        const allowed = [...readRoutes, ...['publish', 'reserve', 'checkpoint', 'complete'].map(action => '/v1/worker/report/' + action)];
        if (active) {
            const read = evidencePath + '/api/v0/cat?arg=' + active.cid;
            allowed.push(read);
            if (exit === 0) assert.equal(routes.filter(path => path === read).length, 1, label);
        }
        assert.ok(routes.every(path => allowed.includes(path))); assert.deepEqual(seen, { signs, claims: 0, broadcasts, attempts }, label);
        if (!signs) assert.deepEqual([...s.traffic, ...routes.filter(path => !readRoutes.includes(path))], []);
        return calls;
    }
    return { ...s, issue, snapshot, scope, launch, restorePair, sign, setFault: path => { fault = path; } };
}

export async function reportSessionCases(t, harness) {
    await t.test('a supervised report verifies through the hosted inbox with only the read RPC configured', async t => {
        const s = await installation(t, harness);
        await json(join(s.root, 'evidence.json'), { rpcUrl: s.f.config.ipfs.url + '/rpc' });
        s.issue();
        assert.deepEqual(await s.launch('hosted report read', { exit: 0, signs: 1, broadcasts: 1 }), ['spend', 'sign']);
        assert.equal((await s.report()).completed, true);
    });
    for (const legacy of [false, true]) await t.test(`changed queue stops before approval (legacy=${legacy})`, async t => {
        const s = await installation(t, harness, { legacy });
        s.issue();
        await json(join(s.root, 'worker.json'), { target: 'another-queue', url: s.service.url });
        assert.deepEqual(await s.launch('changed local queue'), []);
        assert.equal(await s.report(), null);
    });
    for (const size of [131072, 131073]) await t.test(`approval for ${size} frozen bytes`, async t => {
        const s = await installation(t, harness), original = s.open();
        let plan;
        try { ({ plan } = original.select(s.day)); } finally { original.close(); }
        await rename(s.directory, s.directory + '-original');
        await mkdir(s.directory, { mode: 0o700 });
        const journal = openDayJournal(s.directory, s.owner);
        // Include multibyte text so a character count cannot pass the one-byte-over case.
        const text = JSON.stringify({ ...JSON.parse(s.frozen), fixture: 'é' });
        const frozen = text + ' '.repeat(size - Buffer.byteLength(text) - 1) + '\n';
        try { journal.create(plan); journal.freeze(s.day, frozen); journal.export(s.day, frozen); } finally { journal.close(); }
        const cid = receiptBlockCid(Buffer.from(frozen)), fits = size === 131072;
        s.issue({ ...s.scope, cid });
        const calls = await s.launch('evidence byte limit', { exit: fits ? 0 : 1, signs: Number(fits), broadcasts: Number(fits) });
        assert.deepEqual(calls, fits ? ['spend', 'sign'] : []);
        assert.equal(Boolean(s.snapshot().grant.spent), fits);
        const row = await s.report();
        if (fits) {
            assert.ok(row.completed);
            const { report, content } = await verifyLedgerSnapshot({ transactionHash: row.transaction.transactionHash, logIndex: 0, cid,
                nodeAddress: s.execution.nodeAddress }, s.f.settings, { returnContent: true });
            assert.equal(report.status, 'verified'); assert.deepEqual(content, Buffer.from(frozen));
        } else assert.equal(row, null);
        assert.deepEqual(await readFile(join(s.directory, 'reports', s.day + '.json')), Buffer.from(frozen));
    });
    await t.test('separate approvals publish consecutive frozen days under a lower fee cap without claiming the job', async t => {
        const s = await installation(t, harness, { backlogDays: 1 }), first = s.firstDay;
        s.issue();
        assert.deepEqual(await s.launch('earlier day unsigned'), []);
        assert.equal(s.snapshot().grant.spent, null);
        assert.equal(await s.report(), null);
        const journal = s.open();
        try {
            await assert.rejects(logFrozenReport({ ...s.writer, journal, day: s.day, config: s.f.config,
                signer: { address: s.f.reporter.address } }), { message: `Earlier Mycelium day ${first} has no recorded signature. Reconcile it first.` });
            assert.deepEqual(s.traffic, []); assert.equal(journal.reportAttempt(), null);
        } finally { journal.close(); }
        const waiting = await s.store.status(s.job);
        assert.equal(waiting.status, 'queued'); assert.equal(waiting.attempts, 0);
        let previous = null;
        for (const [revision, day] of [first, s.day].entries()) {
            assert.deepEqual(await s.launch('old grant does not cover ' + day, { day }), ['spend']);
            const frozen = await readFile(join(s.directory, 'reports', day + '.json'));
            const cid = receiptBlockCid(frozen);
            s.issue({ ...s.scope, day, cid, previous }, revision);
            if (previous) s.f.config.limits.feePerGas = 4n;
            s.f.blocks.get('pending').baseFeePerGas = previous ? '0x1' : '0x3';
            assert.deepEqual(await s.launch('report only, job still ready: ' + day, { day, exit: 0, signs: 1, broadcasts: 1 }), ['spend', 'sign']);
            assert.deepEqual(await s.store.status(s.job), waiting);
            assert.equal((await s.store.inspect()).queued.ready, 1);
            const transactionHash = s.snapshot().history[revision].hash;
            const { report, content } = await verifyLedgerSnapshot({ nodeAddress: s.execution.nodeAddress, transactionHash, logIndex: 0 },
                s.f.settings, { returnContent: true });
            assert.equal(report.status, 'verified'); assert.equal(report.cid, cid); assert.deepEqual(content, frozen);
            const reopened = s.open();
            try {
                const recovered = await s.recover(reopened);
                assert.deepEqual([recovered.day, recovered.completed, recovered.transaction.transactionHash], [day, true, transactionHash]);
            } finally { reopened.close(); }
            previous = { day, transactionHash };
        }
        assert.deepEqual(s.f.broadcasts.map(tx => [tx.nonce, tx.maxFeePerGas]), [[0, 7n], [1, 3n]]);
        // A separate ordinary run, under the test custodian, processes the original job after both children have exited.
        const { config } = s.f, { nodeAddress } = s.execution;
        assert.equal(await runOne({ ...s.writer, config: { ...config, operationTimeoutMs: 10000 }, allowedSigners: [nodeAddress],
            signer: { address: nodeAddress, signTransaction: s.sign }, fetch: (url, req) => url === config.rpc.url ? s.f.transport(url, req) : fetch(url, req) }), true);
        const ordinary = await s.store.status(s.job);
        assert.deepEqual([ordinary.status, ordinary.attempts, ordinary.transactionHash], ['logged', 1, s.f.broadcasts[2].hash]);
        assert.deepEqual(s.f.broadcasts.map(tx => tx.nonce), [0, 1, 2]);
        assert.deepEqual(s.snapshot().history.map(row => row.hash), s.f.broadcasts.map(tx => tx.hash));
    });
    await t.test('installed report-only start spends once and leaves the queue alone across a paired restore', async t => {
        const s = await installation(t, harness);
        assert.deepEqual(await s.launch('no grant'), ['spend']);
        s.issue();
        await rename(s.path, s.path + '.missing'); assert.deepEqual(await s.launch('missing SQLite'), []);
        await rename(s.path + '.missing', s.path);
        await s.store.claim(s.execution); assert.deepEqual(await s.launch('ordinary already processing', { attempts: 1 }), []);
        await s.restorePair();
        assert.equal(await openReportSlot(s.store, s.execution, s.day, s.cid).reserve('0'), true);
        assert.deepEqual(await s.launch('unmatched inbox reservation'), []);
        await s.restorePair();
        assert.deepEqual(await s.launch('one report approved', { exit: 0, signs: 1, broadcasts: 1 }), ['spend', 'sign']);
        const { transaction, completed } = await s.report(), self = await s.store.status(s.job);
        assert.ok(completed); assert.equal(self.status, 'queued'); assert.equal(self.attempts, 0);
        assert.ok(s.f.bytes.get(s.cid).equals(await readFile(join(s.directory, 'reports', s.day + '.json'))));
        assert.deepEqual(s.snapshot().history.map(row => row.hash), [transaction.transactionHash]);
        assert.deepEqual(s.f.broadcasts.map(tx => [tx.nonce, tx.hash]), [[0, transaction.transactionHash]]);
        await s.restorePair(); assert.deepEqual(await s.launch('spent after paired restore'), ['spend']);
    });
    await t.test('an unused grant cannot outlive an ordinary signature missing from both backups', async t => {
        const s = await installation(t, harness); s.issue();
        const work = await s.store.claim(s.execution), { requestId, lease } = work;
        const { config } = s.f, { nodeAddress } = s.execution;
        await assert.rejects(processWork({ work, config, target: s.writer.target, allowedSigners: [nodeAddress],
            signer: { address: nodeAddress, signTransaction: s.sign },
            fetch: (url, req) => url === config.rpc.url ? s.f.transport(url, req) : fetch(url, req),
            save: async checkpoint => {
                await s.store.checkpoint(requestId, lease, checkpoint);
                if (checkpoint.transaction) throw Error('Fixture cut before broadcast.');
            } }), /Fixture cut before broadcast/);
        const signed = await s.store.status(s.job);
        assert.ok(signed.transactionHash); assert.notEqual(signed.cid, s.cid);
        await s.restorePair(); assert.deepEqual(await s.launch('stale but unspent'), ['spend']);
        assert.equal(s.snapshot().grant.spent, null); assert.equal(s.snapshot().history[0].hash, signed.transactionHash);
        assert.equal(s.f.broadcasts.length, 0);
    });
    await t.test('a job expiring during an approved session never leases the next job', async t => {
        const s = await installation(t, harness); s.issue();
        const next = await signJob(s.f.reporter, s.writer.target, 'next ordinary message');
        await s.store.enqueue(next);
        // Advance the database expiry instead of sleeping through the original signed job's lifetime.
        const afterSpend = () => s.store.pool.query(`UPDATE oya_inbox_jobs SET expires_at=clock_timestamp()
            WHERE target=$1 AND request_id=$2`, [s.writer.target, s.job.requestId]);
        await s.launch('queue head expired during report', { exit: 0, signs: 1, broadcasts: 1, afterSpend });
        const untouched = await s.store.status(next);
        assert.deepEqual([untouched.status, untouched.attempts], ['queued', 0]);
    });
    await t.test('an earlier report signature cannot checkpoint a different frozen day', async t => {
        const s = await installation(t, harness, { backlogDays: 2 }), day = s.firstDay;
        const first = await readFile(join(s.directory, 'reports', day + '.json'));
        s.issue({ ...s.scope, day, cid: receiptBlockCid(first) });
        await s.launch('first report signed', { day, exit: 0, signs: 1, broadcasts: 1 });
        const transactionHash = s.f.broadcasts[0].hash;
        s.issue({ ...s.scope, previous: { day, transactionHash } }, 1);
        // Custody records the second signature, but the live launcher receives the first reply again.
        await s.launch('previous signature reply', { ackFault: 'previous signature reply', signs: 1 });
        const pending = await s.report(), history = s.snapshot().history;
        assert.equal(pending.cid, s.cid); assert.equal(pending.transaction, null); assert.equal(pending.completed, false);
        assert.equal(history.length, 2); assert.notEqual(history[1].hash, transactionHash);
        assert.deepEqual(s.f.broadcasts.map(tx => tx.hash), [transactionHash]);
        const journal = s.open();
        try { assert.deepEqual(journal.reportAttempt(), { day, transactionHash, frozen: first.toString() }); } finally { journal.close(); }
        assert.equal(await s.store.claim(s.execution), null);
    });
    await t.test('a signature lost before the journal reply cannot be repeated after a paired restore', async t => {
        const s = await installation(t, harness); s.issue();
        await s.launch('signature reply lost', { signs: 1, ackFault: 'signature reply lost' });
        const held = s.snapshot(); assert.ok(held.grant.spent); assert.match(held.history[0].hash, /^0x[0-9a-f]{64}$/);
        assert.equal((await s.report()).transaction, null); assert.equal(await s.store.claim(s.execution), null);
        const journal = s.open();
        try { assert.equal(journal.reportAttempt(), null); } finally { journal.close(); }
        await s.restorePair(); assert.deepEqual(await s.launch('replay after missing signer reply'), ['spend']);
        assert.deepEqual(s.snapshot(), held); assert.equal(s.f.broadcasts.length, 0);
    });
    await t.test('a lost completion reply cannot release the session into the ordinary queue', async t => {
        const s = await installation(t, harness); s.issue(); s.setFault('/v1/worker/report/complete');
        await s.launch('report complete reply lost', { signs: 1, broadcasts: 1 }); assert.equal((await s.report()).completed, true);
        await s.restorePair(); assert.deepEqual(await s.launch('replay after lost reply'), ['spend']);
    });
    await t.test('an ordinary lease acquired after approval blocks the report and burns the grant', async t => {
        const s = await installation(t, harness); s.issue();
        assert.deepEqual(await s.launch('ordinary claim after grant', { attempts: 1, afterSpend: () => s.store.claim(s.execution) }), ['spend']);
        assert.ok(s.snapshot().grant.spent);
        assert.equal(await s.report(), null); await s.restorePair();
        assert.deepEqual(await s.launch('spent after racing ordinary lease'), ['spend']);
    });
    await t.test('previous job-scoped grants cannot authorize a report-only session', async t => {
        const s = await installation(t, harness), { kind, ...report } = s.scope;
        for (const legacy of [{ requestId: s.job.requestId, jobDigest: digest(s.job) }, { requestId: null, jobDigest: null }]) {
            s.issue({ version: 1, ...report, ...legacy });
            assert.deepEqual(await s.launch('refused old grant'), ['spend']);
            assert.equal(s.snapshot().grant.spent, null);
        }
        await assert.rejects(s.service.api('/v1/worker/report/claim-job', { target: s.writer.target, execution: s.execution,
            requestId: s.job.requestId, jobDigest: digest(s.job) }), { status: 404 });
        assert.equal((await s.store.status(s.job)).attempts, 0);
    });
    for (const fault of ['lost', 'stale', 'wrong scope']) await t.test('grant refusal: ' + fault, async t => {
        const s = await installation(t, harness); s.issue(fault === 'wrong scope' ? { ...s.scope, previous: 'another history' } : s.scope);
        assert.deepEqual(await s.launch(fault, { ackFault: fault }), ['spend']);
        assert.equal(s.snapshot().grant.spent === null, fault === 'wrong scope');
        assert.deepEqual(await s.launch('replay ' + fault), ['spend']);
    });
}
