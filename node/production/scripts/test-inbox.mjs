import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { Pool } from 'pg';
import { Wallet, keccak256 } from 'ethers';
import { encodeLedgerCall } from '@oyaprotocol/ethereum';
import { InboxStore } from '../src/inbox/store.mjs';
import { validateInspection } from '../src/inbox/inspection.mjs';
import { createInboxServer, createInboxClient } from '../src/inbox/http.mjs';
import { parseInboxConfig } from '../src/inbox/config.mjs';
import { signJob, executionIdentity } from '../src/inbox/protocol.mjs';
import { runOne } from '../src/inbox/worker.mjs';
import { logCheckpointedCid } from '../src/inbox/processor.mjs';
import { openReportSlot, readReportSlot } from '../src/mycelium/report-slot.mjs';
import { recoverReport } from '../src/mycelium/recover-report.mjs';
import { receiptBlockCid } from '../src/retrieval-attestation.mjs';
import { fixture, cid } from '../test/runtime-fixture.mjs';
import { waitForPostgres } from './postgres-readiness.mjs';
import { reportWriterCases } from '../test/report-writer-postgres.mjs';
import { reportInspectionCase } from '../test/report-inspection-postgres.mjs';
import { reportSessionCases } from '../test/report-session-postgres.mjs';

const execute = promisify(execFile);
const postgresImage = 'postgres:17-alpine@sha256:b0f9560a2de083e2cc7382e75f808c7381a32852a7ec49117deedb300e552b24';

test('PostgreSQL inbox persists offline work and fences competing workers and transaction retries', { timeout: 300000 }, async t => {
    const name = `oya-inbox-test-${randomUUID()}`;
    const password = randomBytes(32).toString('hex');
    const docker = async args => (await execute('docker', args, { encoding: 'utf8', timeout: 180000,
        env: { ...process.env, POSTGRES_PASSWORD: password }, maxBuffer: 2 * 1024 * 1024 })).stdout.trim();
    const stores = [];
    const servers = [];
    t.after(async () => {
        for (const server of servers) await new Promise(resolve => server.close(resolve));
        for (const store of stores) if (!store.pool.ended) await store.close();
        await docker(['rm', '-f', '-v', name]).catch(() => {});
    });
    await docker(['run', '-d', '--name', name, '-e', 'POSTGRES_PASSWORD', '-p', '127.0.0.1::5432', postgresImage]);
    const port = Number((await docker(['port', name, '5432'])).split(':').at(-1));
    const database = { host: '127.0.0.1', port, user: 'postgres', password, database: 'postgres', max: 5, connectionTimeoutMillis: 1000 };
    const waitForDatabase = async () => {
        const pool = new Pool({ ...database, max: 1, statement_timeout: 1000, query_timeout: 1000 });
        pool.on('error', () => {});
        try { await waitForPostgres(pool, { signal: t.signal }); }
        finally { await pool.end(); }
    };
    // docker run returns before PostgreSQL is ready. Linux runners can reset TCP
    // connections during that interval; wait once before starting any subtests.
    await waitForDatabase();
    const agent = Wallet.createRandom();
    const newStore = async (overrides = {}) => {
        const config = parseInboxConfig({ target: `test-${randomUUID()}`, allowedSigners: [agent.address],
            execution: { mode: 'ipfs' }, leaseMs: 3000, ...overrides });
        const store = new InboxStore(database, config, async () => {});
        stores.push(store);
        // Readiness is separate from schema setup: initialization errors must fail immediately.
        await store.initialize();
        return store;
    };
    const serve = async store => {
        const workerToken = randomBytes(32).toString('base64url');
        const server = createInboxServer({ config: store.config, workerToken, store,
            publish: async ({ content }) => Buffer.from(content, 'base64') });
        servers.push(server);
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        const url = `http://127.0.0.1:${server.address().port}`;
        return { server, url, workerToken, api: createInboxClient(url, workerToken), publicApi: createInboxClient(url) };
    };
    const expireLease = store => store.pool.query(`UPDATE oya_inbox_jobs SET lease_until=clock_timestamp()-interval '1 second' WHERE target=$1`, [store.config.target]);

    await t.test('the backup guide recovers a logged job and rejects a missing job', async t => {
        const f = await fixture(t);
        const execution = executionIdentity(f.config, f.signer.address);
        const store = await newStore({ execution, allowedSigners: [f.agent.address] });
        const { target } = store.config;
        const job = await signJob(f.agent, target, 'backup drill');
        await store.enqueue(job);
        const { api } = await serve(store);
        await runOne({ api, config: f.config, target, allowedSigners: [f.agent.address], signer: f.signer, fetch: f.transport });
        const saved = await store.status(job);
        assert.equal(saved.status, 'logged');
        assert.ok(saved.cid && saved.transactionHash);

        const { stdout: archive } = await execute('docker', ['exec', name, 'pg_dump', '-U', 'postgres', '-Fc'],
            { encoding: 'buffer', timeout: 30000 });

        // Run the guide's SQL and shell only inside the disposable restore container.
        const guide = await readFile(new URL('../host-inbox.md', import.meta.url), 'utf8');
        const drill = guide.match(/```sh\njob_sql="([^"]+)"\n(docker run .+) sh -ec '([^']+)' (.+)\n```/);
        assert.ok(drill, 'Expected the backup drill in host-inbox.md');
        const [, query, command, script, args] = drill;
        const options = ['--network', 'none', '--log-driver', 'none', '--user', 'postgres'];
        assert.equal(command, `docker run --rm -i --name oya-inbox-restore-drill ${options.join(' ')} "\${pg_image:?}"`);
        assert.equal(args, 'restore "$job_sql" "${target:?}" "${request_id:?}" < "${dump:?}"');
        const restore = (jobTarget, requestId) => {
            const container = `${name}-restore-${randomUUID()}`;
            t.after(() => docker(['rm', '-f', '-v', container]).catch(() => {}));
            const result = spawnSync('docker', ['run', '--rm', '-i', '--name', container, ...options, postgresImage,
                'sh', '-ec', script, 'restore', query, jobTarget, requestId], { input: archive, encoding: 'utf8', timeout: 30000 });
            if (result.error) throw result.error;
            return result;
        };
        const result = restore(target, job.requestId);
        assert.equal(result.status, 0, result.stderr);
        assert.equal(result.stdout.trim(), [target, job.requestId, 'logged', saved.cid, saved.transactionHash].join(','));
        for (const [jobTarget, requestId] of [[target, randomUUID()], [`other-${target}`, job.requestId]]) {
            const missing = restore(jobTarget, requestId);
            const field = jobTarget === target ? 'request ID' : 'target';
            assert.equal(missing.status, 1, `The restore drill should reject the wrong ${field}`);
            assert.equal(missing.stdout, '');
            assert.match(missing.stderr, /Job not found in backup/);
        }
    });

    await t.test('a report and ordinary work cannot reserve the same target writer together', async t => {
        const f = await fixture(t);
        const execution = executionIdentity(f.config, f.signer.address);
        const store = await newStore({ execution });
        const job = await signJob(agent, store.config.target, 'ordinary work');
        await store.enqueue(job);
        const slot = openReportSlot(store, execution, '2030-01-12', cid);
        const [ordinary, report] = await Promise.all([store.claim(execution), slot.reserve('0')]);
        assert.notEqual(Boolean(ordinary), report);
        if (ordinary) {
            assert.equal(await slot.reserve('0'), false);
            await store.retry(ordinary.requestId, ordinary.lease);
            assert.equal(await store.claim(execution), null, 'ordinary job is in retry backoff');
            const { claimRevision } = await readReportSlot(store, execution, null);
            assert.equal(claimRevision, '1');
            assert.equal(await slot.reserve(claimRevision), false, 'backoff is not permission to sign a report');
        } else {
            assert.equal(report, true);
            assert.equal(await store.claim(execution), null);
            assert.equal(await openReportSlot(store, execution, '2030-01-13', cid).reserve('0'), false);
            await assert.rejects(slot.complete({ cid, status: 'logged', transactionHash: `0x${'ab'.repeat(32)}` }), { status: 409 });
            assert.equal(await store.claim(execution), null);
        }
        assert.throws(() => openReportSlot(store, { mode: 'ipfs' }, '2030-01-12', cid), { status: 409 });
        assert.throws(() => openReportSlot(store, execution, '2030-02-30', cid), { status: 400 });
    });

    await t.test('report recovery compares the local attempt with a read-only authenticated inbox lookup', async t => {
        const f = await fixture(t), day = '2030-01-12';
        const execution = executionIdentity(f.config, f.signer.address), store = await newStore({ execution });
        const { api, publicApi } = await serve(store), target = store.config.target;
        const frozen = JSON.stringify({ day, sender: execution.nodeAddress, validated: [] }) + '\n';
        const cid = receiptBlockCid(Buffer.from(frozen)), slot = openReportSlot(store, execution, day, cid);
        const signReport = (cid, nonce) => f.signer.signTransaction({ type: 2, chainId: execution.chainId, to: execution.ledgerContract,
            data: encodeLedgerCall(cid), nonce, gasLimit: 40000, maxFeePerGas: 5n, maxPriorityFeePerGas: 1n });
        const transaction = await signReport(cid, 0);
        const local = { day, frozen, transactionHash: transaction.transactionHash };
        const recover = (witness, overrides) => recoverReport({ target, execution, api, local: witness, limits: f.config.limits, ...overrides });
        const lookup = changes => api('/v1/worker/report', { target, execution, day: null, ...changes });
        assert.equal(await recover(null), null);
        await assert.rejects(recover(null, { api: async () => ({}) }), /checkpoints/);
        await assert.rejects(recover(local), /checkpoints/);
        assert.equal((await lookup()).report, null, 'lookup did not create a reservation');
        await assert.rejects(publicApi('/v1/worker/report', { target, execution, day }), { status: 401 });
        await assert.rejects(lookup({ target: 'another-target' }), { status: 409 });
        await assert.rejects(lookup({ execution: { mode: 'ipfs' } }), { status: 409 });
        await assert.rejects(lookup({ day: '2030-02-31' }), { status: 400 });
        await assert.rejects(lookup({ cid }), { status: 400 });
        assert.equal(await slot.reserve('0'), true);
        await assert.rejects(slot.reserve('0'), { code: 'report_already_reserved' });
        await assert.rejects(recover(local), /checkpoints/, 'an unsigned reservation cannot be resumed by signing');
        await slot.checkpoint({ transaction });
        assert.deepEqual((await lookup()).report, { day }, 'discovery returns only the pending day');
        for (const witness of [null, { ...local, day: '2030-01-11' }, { ...local, frozen: frozen.trimEnd() },
            { ...local, transactionHash: `0x${'00'.repeat(32)}` }]) await assert.rejects(recover(witness), /checkpoints/);
        await assert.rejects(recover(local, { limits: { gasLimit: 1n, feePerGas: 1n } }), { code: 'invalid_transaction_checkpoint' });
        for (const limits of [null, undefined]) await assert.rejects(recover(local, { limits, requireWrites: true }), /checkpoints/);
        assert.deepEqual(await recover(local), { day, cid, transaction, completed: false });
        await slot.complete({ status: 'logged', cid, transactionHash: transaction.transactionHash });
        assert.deepEqual(await recover(local), { day, cid, transaction, completed: true });
        const nextDay = '2030-01-13', nextFrozen = frozen.replace(day, nextDay);
        const nextCid = receiptBlockCid(Buffer.from(nextFrozen)), newer = openReportSlot(store, execution, nextDay, nextCid);
        await assert.rejects(newer.reserve('0', null), { code: 'report_history_changed' });
        await assert.rejects(newer.reserve('0', { day: '2030-01-11', transactionHash: transaction.transactionHash }), { code: 'report_history_changed' });
        assert.equal(await newer.reserve('0', { day, transactionHash: transaction.transactionHash }), true);
        await assert.rejects(recover(local), /checkpoints/, 'a different pending day takes priority over an old completion');
        const next = await signReport(nextCid, 1), nextHash = next.transactionHash;
        await newer.checkpoint({ transaction: next });
        await newer.complete({ status: 'logged', cid: nextCid, transactionHash: nextHash });
        const queue = await signJob(agent, target, 'wait for the report check');
        await store.enqueue(queue);
        const rows = () => store.pool.query('SELECT * FROM oya_mycelium_reports WHERE target=$1 ORDER BY day', [target]).then(r => r.rows);
        const before = await rows();
        await Promise.all([null, local].map(witness => assert.rejects(recover(witness), /checkpoints/, 'missing and old witnesses must both stop')));
        assert.deepEqual((await lookup()).report, { day: nextDay }, 'return only the latest day without its matching witness day');
        assert.equal((await recover({ day: nextDay, frozen: nextFrozen, transactionHash: nextHash })).completed, true);
        await assert.rejects(openReportSlot(store, execution, '2030-01-11', cid).reserve('0'), { code: 'report_day_out_of_order' });
        assert.deepEqual(await rows(), before);
        // An earlier writer could reserve a backdated report. Calendar order alone would now accept nextDay.
        const backDay = '2030-01-11', backFrozen = frozen.replace(day, backDay), backCid = receiptBlockCid(Buffer.from(backFrozen));
        await store.locked(db => db.query('INSERT INTO oya_mycelium_reports(target,day,cid) VALUES ($1,$2,$3)', [target, backDay, backCid]));
        const back = openReportSlot(store, execution, backDay, backCid);
        const older = await signReport(backCid, 2), backHash = older.transactionHash;
        await back.checkpoint({ transaction: older });
        await back.complete({ status: 'failed', cid: backCid, transactionHash: backHash, error: 'transaction_reverted' });
        await assert.rejects(recover({ day: nextDay, frozen: nextFrozen, transactionHash: nextHash }), /checkpoints/);
        assert.equal((await recover({ day: backDay, frozen: backFrozen, transactionHash: backHash })).completed, true);
        assert.equal((await store.status(queue)).attempts, 0);
        assert.equal(f.state.sends, 0);
    });

    await t.test('an older transaction snapshot cannot lease work past a new report reservation', async t => {
        const f = await fixture(t), execution = executionIdentity(f.config, f.signer.address);
        for (const isolation of ['repeatable read', 'serializable']) {
            const store = await newStore({ execution }), { target } = store.config;
            const strict = new InboxStore({ ...database, options: `-c default_transaction_isolation=${isolation.replace(' ', '\\ ')}` }, store.config);
            stores.push(strict);
            await assert.rejects(openReportSlot(strict, execution, '2030-01-12', cid).reserve('0'), { code: 'unsupported_report_isolation' });
            const old = await strict.pool.connect();
            try {
                await old.query('BEGIN');
                await old.query('SELECT target FROM oya_inbox_targets WHERE target=$1', [target]);
                assert.equal(await openReportSlot(store, execution, '2030-01-12', cid).reserve('0'), true);
                // This is the lock that both current and pre-report inboxes take before granting a lease.
                await assert.rejects(old.query('SELECT target FROM oya_inbox_targets WHERE target=$1 FOR UPDATE', [target]), { code: '40001' });
            } finally { await old.query('ROLLBACK'); old.release(); }
        }
    });

    for (const receiptMode of ['mined', 'reverted']) {
        await t.test(`a ${receiptMode} report releases queued work only after reconciling its saved transaction`, async t => {
            const f = await fixture(t);
            const execution = executionIdentity(f.config, f.signer.address);
            const store = await newStore({ execution });
            const slot = openReportSlot(store, execution, '2030-01-12', cid);
            assert.equal(await slot.reserve('0'), true);
            const ordinary = await signJob(agent, store.config.target, 'ready behind the report');
            await store.enqueue(ordinary);
            // A pre-report inbox can attempt the original lease UPDATE against an upgraded database.
            const legacyLease = await store.locked(db => db.query(`UPDATE oya_inbox_jobs SET status='processing',lease=$3,
                attempts=attempts+1 WHERE target=$1 AND request_id=$2 RETURNING request_id`,
            [store.config.target, ordinary.requestId, randomUUID()]));
            assert.equal(legacyLease.rowCount, 0);
            assert.equal((await store.status(ordinary)).attempts, 0);
            const options = { cid, config: f.config, signer: f.signer, fetch: f.transport };
            await assert.rejects(logCheckpointedCid({ ...options, save: async change => {
                await slot.checkpoint(change);
                throw new Error('checkpoint response lost');
            } }), /checkpoint response lost/);
            assert.equal(f.state.sends, 0);
            const { transaction } = (await readReportSlot(store, execution, '2030-01-12')).report;
            await slot.checkpoint({ transaction });
            const rawTransaction = await f.wallet.signTransaction({ type: 2, chainId: execution.chainId, to: execution.ledgerContract,
                data: encodeLedgerCall(cid), nonce: 3, gasLimit: 40000, maxFeePerGas: 5n, maxPriorityFeePerGas: 1n });
            await assert.rejects(slot.checkpoint({ transaction: { rawTransaction, transactionHash: keccak256(rawTransaction) } }), { status: 409 });
            assert.equal(await store.claim(execution), null);
            f.state.receiptMode = receiptMode;
            const result = await logCheckpointedCid({ ...options, transaction, save: () => assert.fail('second checkpoint') });
            assert.equal(result.status, receiptMode === 'mined' ? 'logged' : 'failed');
            if (receiptMode === 'reverted') assert.equal(result.error, 'transaction_reverted');
            await slot.complete(result);
            await slot.complete(result);
            assert.deepEqual((await readReportSlot(store, execution, '2030-01-12')).report, { day: '2030-01-12', cid, transaction, completed: true });
            await assert.rejects(slot.reserve('0'), { status: 409 });
            assert.equal((await store.claim(execution)).requestId, ordinary.requestId);
            assert.equal(f.state.signs, 1);
        });
    }

    await reportWriterCases(t, { newStore, serve });
    for (const legacy of [false, true]) await reportInspectionCase(t, { newStore, serve }, legacy);
    await reportSessionCases(t, { newStore, serve });

    await t.test('inspection snapshots are target-scoped, bounded and do not advance expired or leased work', async () => {
        const store = await newStore({ maxJobs: 6 });
        const service = await serve(store);
        const inspect = async () => validateInspection(await service.api('/v1/worker/inspect', { target: store.config.target }), store.config.target);
        const empty = await inspect();
        assert.equal(empty.head, null);
        assert.deepEqual(empty.capacity, { maxJobs: 6, retainedJobs: 0, availableJobs: 6 });
        const other = await newStore();
        await other.enqueue(await signJob(agent, other.config.target, 'other target'));
        const jobs = [];
        for (const status of ['queued', 'queued', 'published', 'logged', 'failed', 'expired']) {
            const job = await signJob(agent, store.config.target, status);
            jobs.push(job);
            await store.enqueue(job);
            if (status !== 'queued') await store.pool.query('UPDATE oya_inbox_jobs SET status=$3 WHERE target=$1 AND request_id=$2',
                [store.config.target, job.requestId, status]);
        }
        await store.pool.query(`UPDATE oya_inbox_jobs SET expires_at=clock_timestamp()-interval '1 second'
            WHERE target=$1 AND request_id=$2`, [store.config.target, jobs[0].requestId]);
        const rows = async () => (await store.pool.query('SELECT * FROM oya_inbox_jobs WHERE target=$1 ORDER BY request_id', [store.config.target])).rows;
        const before = await rows();
        const full = await inspect();
        assert.deepEqual(await rows(), before, 'inspection must not expire, prune or otherwise mutate rows');
        assert.deepEqual(full.counts, { queued: 2, processing: 0, published: 1, logged: 1, failed: 1, expired: 1 });
        assert.deepEqual(full.capacity, { maxJobs: 6, retainedJobs: 6, availableJobs: 0 });
        assert.equal(full.queued.ready, 1);
        assert.equal(full.queued.expiredPendingSweep, 1);
        assert.equal(full.head.requestId, jobs[1].requestId);
        assert.equal(full.head.leaseState, 'available');
        assert.equal(full.head.checkpoint, 'none');
        const directory = await mkdtemp(join(tmpdir(), 'oya-inspect-postgres-'));
        try {
            const tokenFile = join(directory, 'token');
            await writeFile(tokenFile, service.workerToken, { mode: 0o600 });
            const output = await execute(process.execPath, [new URL('../src/inbox/client.mjs', import.meta.url).pathname,
                'inspect', service.url, store.config.target, tokenFile], { timeout: 15000 });
            assert.equal(output.stderr, '');
            const cli = validateInspection(JSON.parse(output.stdout), store.config.target);
            assert.deepEqual(cli.counts, full.counts);
            assert.deepEqual(cli.head, full.head);
            assert.deepEqual(await rows(), before);
        } finally { await rm(directory, { recursive: true, force: true }); }
        assert.equal(JSON.stringify(full).includes('payload'), false);
        assert.equal(JSON.stringify(full).includes('signature'), false);
        await assert.rejects(service.publicApi('/v1/worker/inspect', { target: store.config.target }), { status: 401 });
        await assert.rejects(service.api('/v1/worker/inspect', { target: other.config.target }), { status: 409 });
        const work = await store.claim({ mode: 'ipfs' });
        const active = await inspect();
        assert.equal(active.head.requestId, work.requestId);
        assert.equal(active.head.leaseState, 'active');
        assert.equal(active.counts.expired, 2);
        assert.equal(active.queued.expiredPendingSweep, 0);
        await store.checkpoint(work.requestId, work.lease, { cid });
        assert.equal((await inspect()).head.checkpoint, 'cid');
        await store.retry(work.requestId, work.lease);
        assert.equal((await inspect()).head.leaseState, 'backoff');
        await expireLease(store);
        const retry = await inspect();
        assert.equal(retry.head.leaseState, 'available');
        assert.equal(retry.head.checkpoint, 'cid');
        assert.equal(retry.head.attempts, 1);
        const recovered = await store.claim({ mode: 'ipfs' });
        await store.complete(recovered.requestId, recovered.lease, { status: 'published', cid });
        const done = await inspect();
        assert.equal(done.head, null);
        assert.equal(done.counts.published, 2);
        assert.equal(done.capacity.availableJobs, 0, 'terminal replay records still occupy capacity');
    });

    await t.test('inspection uses claim ordering and keeps expired processing work ahead of queued work', async () => {
        const store = await newStore();
        const ids = ['00000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000001'];
        for (const requestId of ids) await store.enqueue(await signJob(agent, store.config.target, 'ordered', { requestId }));
        await store.pool.query(`UPDATE oya_inbox_jobs SET created_at='2026-01-01T00:00:00Z' WHERE target=$1`, [store.config.target]);
        assert.equal((await store.inspect()).head.requestId, ids[1]);
        const work = await store.claim({ mode: 'ipfs' });
        assert.equal(work.requestId, ids[1]);
        await store.pool.query(`UPDATE oya_inbox_jobs SET expires_at=clock_timestamp()-interval '1 second',
            created_at=clock_timestamp(), lease_until=clock_timestamp()-interval '1 second'
            WHERE target=$1 AND request_id=$2`, [store.config.target, work.requestId]);
        store.config.maxJobs = 1;
        const snapshot = validateInspection(await store.inspect(), store.config.target);
        assert.deepEqual(snapshot.capacity, { maxJobs: 1, retainedJobs: 2, availableJobs: 0 });
        assert.equal(snapshot.head.requestId, work.requestId);
        assert.equal(snapshot.head.leaseState, 'available');
        assert.equal(snapshot.queued.ready, 1);
        assert.equal((await store.claim({ mode: 'ipfs' })).requestId, snapshot.head.requestId);
    });

    await t.test('inspection does not acquire writer locks and recovers after its SQL deadline', async () => {
        const store = await newStore();
        await store.enqueue(await signJob(agent, store.config.target, 'inspect through writer lock'));
        const writer = await store.pool.connect();
        try {
            await writer.query('BEGIN');
            await writer.query('SELECT target FROM oya_inbox_targets WHERE target=$1 FOR UPDATE', [store.config.target]);
            assert.equal((await store.inspect()).counts.queued, 1);
            // An exclusive table lock simulates a long schema operation. The inspection's
            // statement deadline must roll back, return its pool client and permit a retry.
            await writer.query('LOCK TABLE oya_inbox_jobs IN ACCESS EXCLUSIVE MODE');
            await assert.rejects(store.inspect(), { code: '57014' });
        } finally { await writer.query('ROLLBACK'); writer.release(); }
        assert.equal((await store.inspect()).counts.queued, 1);
        const client = await store.pool.connect();
        try {
            assert.notEqual((await client.query('SHOW statement_timeout')).rows[0].statement_timeout, '2s');
            assert.equal((await client.query('SHOW transaction_read_only')).rows[0].transaction_read_only, 'off');
        } finally { client.release(); }
    });

    await t.test('offline submission, idempotency, authorization, capacity, and service/database restart', async () => {
        let store = await newStore({ maxJobs: 2 });
        const service = await serve(store);
        const job = await signJob(agent, store.config.target, 'queued while offline');
        const accepted = await service.publicApi('/v1/jobs', job);
        assert.equal(accepted.status, 'queued');
        assert.equal((await service.publicApi('/v1/jobs', JSON.parse(JSON.stringify(job)))).requestId, accepted.requestId);
        const changed = await signJob(agent, store.config.target, 'new content', { requestId: job.requestId });
        await assert.rejects(service.publicApi('/v1/jobs', changed), { status: 409 });
        await assert.rejects(service.publicApi('/v1/status', changed), { status: 404 });
        await assert.rejects(service.publicApi('/v1/jobs', { ...job, requestId: randomUUID() }), { status: 403 });
        await assert.rejects(service.publicApi('/v1/worker/claim', { execution: { mode: 'ipfs' } }), { status: 401 });
        await service.publicApi('/v1/jobs', await signJob(agent, store.config.target, 'second'));
        await assert.rejects(service.publicApi('/v1/jobs', await signJob(agent, store.config.target, 'capacity')), { status: 429 });
        await new Promise(resolve => service.server.close(resolve));
        await store.close();
        await docker(['restart', name]);
        // Docker Desktop may allocate a new published ephemeral port on restart.
        database.port = Number((await docker(['port', name, '5432'])).split(':').at(-1));
        await waitForDatabase();
        store = await newStore({ target: store.config.target, maxJobs: 2 });
        const restarted = await serve(store);
        assert.equal((await restarted.publicApi('/v1/status', job)).status, 'queued');
        const afterRestart = validateInspection(await store.inspect(), store.config.target);
        assert.equal(afterRestart.counts.queued, 2);
        assert.equal(afterRestart.head.requestId, job.requestId);
        await assert.rejects(restarted.api('/v1/worker/claim', { target: 'wrong-target', execution: { mode: 'ipfs' } }), { status: 409 });
        const claim = await restarted.api('/v1/worker/claim', { target: store.config.target, execution: { mode: 'ipfs' } });
        await restarted.api('/v1/worker/checkpoint', { requestId: claim.work.requestId, lease: claim.work.lease, checkpoint: { cid } });
        await restarted.api('/v1/worker/complete', { requestId: claim.work.requestId, lease: claim.work.lease, result: { status: 'published', cid } });
        assert.equal((await restarted.publicApi('/v1/status', job)).status, 'published');
        const row = await restarted.publicApi('/v1/status', job);
        assert.equal('job' in row || 'lease' in row || 'rawTransaction' in row, false);
    });

    await t.test('concurrent claims serialize, expired claims retain checkpoints, and stale workers cannot mutate', async () => {
        const store = await newStore();
        const job = await signJob(agent, store.config.target, 'first');
        await store.enqueue(job);
        await store.enqueue(await signJob(agent, store.config.target, 'second'));
        const claims = await Promise.all(Array.from({ length: 6 }, () => store.claim({ mode: 'ipfs' })));
        assert.equal(claims.filter(Boolean).length, 1);
        const first = claims.find(Boolean);
        await store.checkpoint(first.requestId, first.lease, { cid });
        await assert.rejects(store.claim({ mode: 'ledger' }), { code: 'execution_identity_mismatch' });
        await expireLease(store);
        const second = await store.claim({ mode: 'ipfs' });
        assert.equal(second.requestId, first.requestId);
        assert.notEqual(second.lease, first.lease);
        assert.equal(second.checkpoint.cid, cid);
        await assert.rejects(store.complete(first.requestId, first.lease, { status: 'published', cid }), { code: 'lease_lost' });
        await assert.rejects(store.renew(first.requestId, first.lease), { code: 'lease_lost' });
        await store.complete(second.requestId, second.lease, { status: 'published', cid });
        assert.notEqual((await store.claim({ mode: 'ipfs' })).requestId, first.requestId);
    });

    await t.test('a default job prepared two days ago can still be admitted and claimed', async t => {
        const store = await newStore();
        const service = await serve(store);
        const preparedAt = Date.now() - 2 * 86400_000;
        const clock = t.mock.method(Date, 'now', () => preparedAt);
        const job = await signJob(agent, store.config.target, 'laptop offline for two days');
        clock.mock.restore();
        assert.equal(job.expiresAt, preparedAt + 604800_000);
        assert.equal((await service.publicApi('/v1/jobs', job)).status, 'queued');
        const work = await store.claim({ mode: 'ipfs' });
        assert.deepEqual(work.job, job);
        await store.checkpoint(work.requestId, work.lease, { cid });
        await store.complete(work.requestId, work.lease, { status: 'published', cid });
        assert.equal((await service.publicApi('/v1/status', job)).status, 'published');
        assert.equal((await store.prune()).deleted, 0, 'terminal jobs retain their signed replay protection');
    });

    await t.test('expired signed jobs remain queryable until pruning and cannot be replayed afterward', async t => {
        const store = await newStore();
        const service = await serve(store);
        const past = Date.now() - 14 * 86400_000;
        // Seed as if admitted in the past; the database still uses its real current clock.
        const clock = t.mock.method(Date, 'now', () => past);
        const job = await signJob(agent, store.config.target, 'old signed job');
        await store.enqueue(job);
        clock.mock.restore();
        assert.equal(await store.claim({ mode: 'ipfs' }), null);
        assert.equal((await service.publicApi('/v1/status', job)).status, 'expired');
        await assert.rejects(service.publicApi('/v1/jobs', job), { status: 400 });
        // Test both sides of the retention cutoff without a seven-day wall-clock wait.
        await store.pool.query(`UPDATE oya_inbox_jobs SET expires_at=clock_timestamp()-interval '7 days'+interval '1 minute'
            WHERE target=$1`, [store.config.target]);
        assert.equal((await store.prune()).deleted, 0);
        await store.pool.query(`UPDATE oya_inbox_jobs SET expires_at=clock_timestamp()-interval '7 days'-interval '1 minute'
            WHERE target=$1`, [store.config.target]);
        assert.equal((await store.prune()).deleted, 1);
        await assert.rejects(service.publicApi('/v1/status', job), { status: 404 });
        await assert.rejects(service.publicApi('/v1/jobs', job), { status: 400 });
    });

    await t.test('queued expiry, retry exhaustion, and pruning retain unexpired replay records', async () => {
        const store = await newStore();
        const job = await signJob(agent, store.config.target, 'expire');
        await store.enqueue(job);
        await store.pool.query(`UPDATE oya_inbox_jobs SET expires_at=clock_timestamp()-interval '1 second' WHERE target=$1`, [store.config.target]);
        assert.equal(await store.claim({ mode: 'ipfs' }), null);
        assert.equal((await store.status(job)).status, 'expired');
        assert.equal((await store.prune()).deleted, 0);
        await store.pool.query(`UPDATE oya_inbox_jobs SET expires_at=clock_timestamp()-interval '8 days' WHERE target=$1`, [store.config.target]);
        assert.equal((await store.prune()).deleted, 1);
        const retryJob = await signJob(agent, store.config.target, 'retry');
        await store.enqueue(retryJob);
        for (let i = 0; i < 10; i++) {
            const work = await store.claim({ mode: 'ipfs' });
            await store.retry(work.requestId, work.lease);
            await expireLease(store);
        }
        assert.equal((await store.status(retryJob)).status, 'failed');
    });

    await t.test('transaction checkpoints reject replacement, wrong execution, and stale leases', async t => {
        const f = await fixture(t);
        const identity = executionIdentity(f.config, f.signer.address);
        const store = await newStore({ execution: identity, allowedSigners: [f.agent.address] });
        const job = await signJob(f.agent, store.config.target, 'immutable transaction');
        await store.enqueue(job);
        const work = await store.claim(identity);
        await store.checkpoint(work.requestId, work.lease, { cid });
        const transaction = async (nonce, chainId = 31337) => {
            const rawTransaction = await f.wallet.signTransaction({ type: 2, chainId, nonce, to: f.config.ledgerContract,
                data: encodeLedgerCall(cid), value: 0n, gasLimit: 50000n, maxFeePerGas: 2n, maxPriorityFeePerGas: 1n });
            return { rawTransaction, transactionHash: keccak256(rawTransaction) };
        };
        const first = await transaction(0);
        await store.checkpoint(work.requestId, work.lease, { transaction: first });
        await store.checkpoint(work.requestId, work.lease, { transaction: first });
        await assert.rejects(store.checkpoint(work.requestId, work.lease, { transaction: await transaction(1) }), { code: 'checkpoint_conflict' });
        await assert.rejects(store.checkpoint(work.requestId, work.lease, { transaction: await transaction(0, 1) }), { code: 'invalid_transaction_checkpoint' });
        await store.pool.query('UPDATE oya_inbox_jobs SET attempts=100 WHERE target=$1', [store.config.target]);
        assert.equal((await store.retry(work.requestId, work.lease)).status, 'processing');
        await expireLease(store);
        const reclaimed = await store.claim(identity);
        await assert.rejects(store.checkpoint(work.requestId, work.lease, { transaction: first }), { code: 'lease_lost' });
        assert.deepEqual(reclaimed.checkpoint.transaction, first);
        const differentConfig = new InboxStore(database, { ...store.config, execution: { mode: 'ipfs' } });
        stores.push(differentConfig);
        await assert.rejects(differentConfig.initialize(), /execution identity changed/);
    });

    await t.test('long-running work renews its lease and stays unavailable to competing claims', async t => {
        const f = await fixture(t);
        const store = await newStore({ allowedSigners: [f.agent.address] });
        const service = await serve(store);
        const job = await signJob(f.agent, store.config.target, 'long IPFS publication');
        await service.publicApi('/v1/jobs', job);
        let renewals = 0;
        const api = async (path, body, signal) => {
            const result = await service.api(path, body, signal);
            if (path.endsWith('/renew')) renewals++;
            return result;
        };
        f.state.onUpload = async () => {
            await delay(3500);
            assert.equal(await store.claim({ mode: 'ipfs' }), null);
        };
        await runOne({ api, config: { ...f.config, mode: 'ipfs', operationTimeoutMs: 10000 }, target: store.config.target,
            allowedSigners: [f.agent.address], fetch: f.transport });
        assert.ok(renewals >= 2);
        assert.equal((await store.status(job)).status, 'published');
    });

    for (const boundary of ['checkpoint_ack', 'broadcast_receipt', 'completion_ack']) {
        await t.test(`${boundary === 'completion_ack' ? 'Ledger completion status' : 'Ledger recovery'} after ${boundary} loss and job expiry keeps one prepared transaction`, async t => {
            const f = await fixture(t, { receiptTimeoutMs: 30 });
            const identity = executionIdentity(f.config, f.signer.address);
            const store = await newStore({ execution: identity, allowedSigners: [f.agent.address] });
            const service = await serve(store);
            const job = await signJob(f.agent, store.config.target, `recovery ${boundary}`);
            await service.publicApi('/v1/jobs', job);
            await service.publicApi('/v1/jobs', await signJob(f.agent, store.config.target, 'later work'));
            let interrupted = false;
            const api = async (path, body, signal) => {
                const result = await service.api(path, body, signal);
                if (!interrupted && ((boundary === 'checkpoint_ack' && body.checkpoint?.transaction) ||
                    (boundary === 'completion_ack' && path.endsWith('/complete')))) {
                    interrupted = true;
                    throw new Error('Simulated lost acknowledgement');
                }
                return result;
            };
            f.state.onReceipt = async () => {
                f.state.receiptMode = f.state.sends && boundary !== 'broadcast_receipt' ? 'mined' : 'pending';
            };
            const options = { api, config: f.config, target: store.config.target, allowedSigners: [f.agent.address],
                signer: f.signer, fetch: f.transport };
            await runOne(options);
            assert.equal(f.state.signs, 1);
            const first = await store.status(job);
            assert.ok(first.transactionHash);
            // Advance host expiry and the database deadline without changing signed bytes.
            t.mock.method(Date, 'now', () => job.expiresAt + 1);
            await store.pool.query(`UPDATE oya_inbox_jobs SET expires_at=clock_timestamp()-interval '1 second'
                WHERE target=$1 AND request_id=$2`, [store.config.target, job.requestId]);
            if (boundary !== 'completion_ack') {
                assert.equal(first.status, 'processing');
                assert.equal(first.error, 'awaiting_reconciliation');
                const snapshot = validateInspection(await store.inspect(), store.config.target);
                assert.equal(snapshot.head.requestId, job.requestId);
                assert.equal(snapshot.head.checkpoint, 'transaction');
                assert.equal(snapshot.head.leaseState, 'backoff');
                assert.equal(snapshot.queued.ready, 1);
                assert.equal('rawTransaction' in snapshot.head, false);
                assert.equal(await store.claim(identity), null, 'unresolved transaction blocks later work');
                assert.equal(f.state.sends, boundary === 'checkpoint_ack' ? 0 : 1);
                await expireLease(store);
                f.state.onReceipt = async () => { f.state.receiptMode = f.state.sends ? 'mined' : 'pending'; };
                await runOne({ ...options, api: service.api });
            }
            const final = await store.status(job);
            assert.equal(final.status, 'logged');
            const snapshot = validateInspection(await store.inspect(), store.config.target);
            assert.equal(snapshot.counts.logged, 1);
            assert.equal(snapshot.head.status, 'queued');
            assert.equal(snapshot.head.checkpoint, 'none');
            assert.equal(final.transactionHash, first.transactionHash);
            assert.equal(f.state.signs, 1);
            assert.equal(f.state.sends, 1);
            assert.equal(f.state.uploads, 1);
            assert.equal((await service.publicApi('/v1/status', job)).status, 'logged');
            await assert.rejects(service.publicApi('/v1/jobs', job), { status: 400 });
        });
    }
});
