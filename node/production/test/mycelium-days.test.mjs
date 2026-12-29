import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { runMyceliumDays } from '../src/mycelium/days.mjs';
import { signJob, validateJob, MAX_JOB_LIFETIME_MS } from '../src/inbox/protocol.mjs';
import { openDayJournal, restoreFrozenReport } from '../src/mycelium/journal.mjs';
import { services } from './fixtures/mycelium-services.mjs';

const dayOf = ms => new Date(ms).toISOString().slice(0, 10);
const stopped = { name: 'AbortError' };
async function setup(t, count = 1) {
    const f = await services(t);
    const directory = await mkdtemp(join(tmpdir(), 'mycelium-days-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    // Noon today keeps the simulated sweep on one UTC day and signed jobs valid on the real inbox clock.
    const start = Date.parse(dayOf(Date.now()) + 'T12:00:00Z');
    const clock = { time: start };
    const opts = { directory, roster: f.nodes.slice(0, count), signer: f.reporter, settings: f.settings, now: () => clock.time };
    const day = dayOf(start), report = join(directory, 'reports', `${day}.json`);
    const jobFile = (i = 0) => join(directory, 'jobs', `${day}-${opts.roster[i].nodeAddress.toLowerCase()}`, 'job.json');
    const noSigning = { address: f.reporter.address, signMessage: () => assert.fail('signed twice') };
    async function run(overrides = {}, sleep) {
        const c = new AbortController();
        await assert.rejects(runMyceliumDays({ ...opts, signal: c.signal, ...overrides, sleep: async (ms, signal) => {
            signal.throwIfAborted();
            if (sleep) return sleep(ms, c);
            if (existsSync(report)) c.abort(); else clock.time += ms;
        } }), stopped);
    }
    return { f, opts, clock, start, day, report, jobFile, noSigning, run };
}

// Kill a real owner after the inbox committed the job but before the caller received the reply.
test('lost admission and hard process death: a second owner can only observe the exact self-job', { timeout: 15000 }, async t => {
    const { f, opts, start, clock, jobFile, report, run, noSigning } = await setup(t);
    const child = spawn(process.execPath, ['--input-type=module', '-e', `
        import { Wallet } from 'ethers';
        import { runMyceliumDays } from './src/mycelium/days.mjs';
        const { key, start, ...opts } = await new Promise(resolve => process.once('message', resolve));
        await runMyceliumDays({ ...opts, signer: new Wallet(key), now: () => start, transport: async (url, req) => {
            const response = await fetch(url, req);
            if (response.status !== 202) throw new Error('fixture did not admit');
            process.send(JSON.parse(req.body).requestId);
            await new Promise(() => {});
        } });`], { cwd: new URL('../', import.meta.url), stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
    const exited = once(child, 'exit');
    t.after(() => { child.kill('SIGKILL'); });
    const admitted = once(child, 'message');
    child.send({ directory: opts.directory, roster: opts.roster, settings: opts.settings, start, key: f.reporter.privateKey });
    const [id] = await Promise.race([admitted, exited.then(() => { throw new Error('owner exited before admission'); })]);
    assert.deepEqual(f.submissions, [id]);
    await assert.rejects(runMyceliumDays(opts), /locked/);
    const original = await readFile(jobFile());
    assert.equal((await stat(jobFile())).mode & 0o777, 0o600);
    child.kill('SIGKILL'); await exited;
    let attempts = 0;
    await run({ signer: noSigning, transport: async (url, req) => {
        assert.ok(url.endsWith('/v1/status'));
        assert.deepEqual(JSON.parse(req.body), JSON.parse(original).job);
        if (++attempts === 1) return new Response('', { status: 404 });
        if (attempts === 2) return Response.json({ requestId: id, status: 'processing' });
        return fetch(url, req);
    } });
    assert.equal(clock.time - start, 90_000);
    assert.deepEqual(f.submissions, [id]); assert.deepEqual(f.polls, [id]);
    assert.deepEqual(await readFile(jobFile()), original);
    const bytes = await readFile(report);
    assert.deepEqual(JSON.parse(bytes).validated, [{ node: noSigning.address.toLowerCase(), tx: f.jobs.get(id).result.transactionHash }]);
    await run({ signer: noSigning, transport: () => assert.fail('polled a frozen day') });
    assert.deepEqual(await readFile(report), bytes);
});

test('partial sweep survives abort; only verified bytes make the frozen list', async t => {
    const { f, opts, jobFile, report, run, clock, start, noSigning } = await setup(t, 3);
    const c = new AbortController();
    await assert.rejects(runMyceliumDays({ ...opts, signal: c.signal, sleep: ms => { clock.time += ms; }, transport: (url, req) => {
        if (url.endsWith('/v1/status') && JSON.parse(req.body).target === f.targets.ipfs) { c.abort(); throw c.signal.reason; }
        return fetch(url, req);
    } }), stopped);
    assert.equal(f.submissions.length, 3); assert.deepEqual(f.polls, [f.submissions[0]]);
    // The verified observation must already be durable, independent of later file and evidence availability.
    await rm(jobFile()); f.bytes.delete(f.jobs.get(f.submissions[0]).result.cid);
    let sleeps = 0;
    await run({ signer: noSigning }, (ms, controller) => {
        if (existsSync(report)) controller.abort();
        else clock.time = ++sleeps === 1 ? clock.time + ms : start + 3600_000;
    });
    const result = JSON.parse(await readFile(report));
    assert.deepEqual(result.validated, [{ node: opts.roster[0].nodeAddress.toLowerCase(), tx: f.jobs.get(f.submissions[0]).result.transactionHash }]);
    assert.deepEqual(result.unconfirmed, [
        { node: opts.roster[1].nodeAddress.toLowerCase(), status: 'timeout', lastStatus: 'published' },
        { node: opts.roster[2].nodeAddress.toLowerCase(), status: 'evidence_mismatch' },
    ]);
    assert.equal(f.submissions.length, 3); assert.equal(f.broadcasts.length, 2, 'receiver fixture logs only');
});

test('same challenge in a different valid request and changed destination are refused before status', async t => {
    const { f, opts, jobFile, run, clock, noSigning } = await setup(t);
    await run({}, (_ms, c) => c.abort());
    const original = JSON.parse(await readFile(jobFile()));
    for (const wrong of [{ ...original, destination: { ...original.destination, origin: new URL(f.nodes[1].url).origin } },
        { ...original, job: await signJob(f.reporter, original.job.target, original.job.message.text) }]) {
        clock.time += 30_000;
        await writeFile(jobFile(), JSON.stringify(wrong));
        await assert.rejects(runMyceliumDays({ ...opts, signer: noSigning }), /does not match|identity changed/);
    }
    assert.equal(f.polls.length, 0); assert.equal(f.submissions.length, 1);
    await rm(jobFile()); clock.time += 30_000;
    await run({ signer: noSigning });
    assert.equal(f.submissions.length, 1);
});

test('resume past cutoff freezes yesterday before starting today; no missed days are created', async t => {
    const { f, opts, clock, start, run, report, day } = await setup(t);
    // The real inbox and signer must see the simulated dates during this multi-day jump.
    t.mock.method(Date, 'now', () => clock.time);
    clock.time = start - 2 * 86400_000;
    const previous = dayOf(clock.time), file = join(opts.directory, 'reports', previous + '.json');
    await run({}, (_ms, c) => c.abort());
    clock.time = start;
    await run({ transport: (url, req) => {
        assert.ok(existsSync(file));
        assert.ok(JSON.parse(req.body).message.text.includes(day));
        return fetch(url, req);
    } });
    assert.deepEqual(JSON.parse(await readFile(file)).unconfirmed, [{ node: opts.signer.address.toLowerCase(), status: 'timeout', lastStatus: 'queued' }]);
    assert.ok(existsSync(report)); assert.equal(f.submissions.length, 2); assert.equal(f.polls.length, 1);
    assert.deepEqual((await readdir(join(opts.directory, 'reports'))).sort(), [previous, day].map(d => d + '.json'));
});

test('a stalled status cannot extend the original cutoff or contribute a late hash', { timeout: 15000 }, async t => {
    const { f, opts, run, start, clock, report, noSigning } = await setup(t);
    await run({}, (_ms, c) => c.abort());
    const remainingMs = 80;
    clock.time = start + 3600_000 - remainingMs;
    // Reading and validating the saved job can take longer than the remaining window.
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const started = Promise.withResolvers(), reply = Promise.withResolvers();
    const resumed = run({ signer: noSigning, transport: (url, req) => {
        started.resolve({ url, signal: req.signal });
        return reply.promise;
    } });
    const request = await Promise.race([started.promise, resumed]);
    assert.ok(request?.url.endsWith('/v1/status'));
    t.mock.timers.tick(remainingMs - 1);
    assert.equal(request.signal.aborted, false);
    t.mock.timers.tick(1);
    assert.equal(request.signal.aborted, true);
    await resumed;
    t.mock.timers.reset();

    const bytes = await readFile(report), [id] = f.submissions;
    reply.resolve(Response.json({ requestId: id, ...f.jobs.get(id).result }));
    await run({ signer: noSigning });
    assert.deepEqual(await readFile(report), bytes);
    assert.deepEqual(JSON.parse(bytes).validated, []);
    assert.deepEqual(JSON.parse(bytes).unconfirmed, [{ node: opts.signer.address.toLowerCase(), status: 'timeout', lastStatus: 'queued' }]);
});

test('a cutoff between the two signatures prevents the second signature and POST', async t => {
    const { f, run, clock, start, report } = await setup(t);
    let signs = 0;
    await run({ signer: { address: f.reporter.address, async signMessage(value) {
        signs++; clock.time = start + 3600_000; return f.reporter.signMessage(value);
    } } });
    assert.equal(signs, 1); assert.equal(f.submissions.length, 0); assert.deepEqual(JSON.parse(await readFile(report)).validated, []);
});

test('designation gates fresh sends, including untouched slots on restart with changed authorization', async t => {
    const { f, opts, run, clock, report } = await setup(t, 3);
    await assert.rejects(runMyceliumDays({ ...opts, roster: opts.roster.map(r => ({ ...r, mycelium: false })) }), /not designated/);
    const c = new AbortController();
    await assert.rejects(runMyceliumDays({ ...opts, signal: c.signal, transport: async (url, req) => {
        await fetch(url, req); c.abort(); throw c.signal.reason;
    } }), stopped);
    clock.time += 30_000;
    await run({ roster: opts.roster.map(r => ({ ...r, mycelium: false })) });
    assert.equal(f.submissions.length, 1); assert.equal(f.polls.length, 0);
    assert.deepEqual(JSON.parse(await readFile(report)).unconfirmed.map(e => e.status), Array(3).fill('not_authorized'));
});

test('a changed registry route receives neither a replacement send nor the old signed status request', async t => {
    const { f, opts, run, report, noSigning } = await setup(t);
    await run({}, (_ms, controller) => controller.abort());
    const receiver = { ...opts.roster[0], url: f.nodes[1].url };
    await run({ roster: [receiver], signer: noSigning, transport: () => assert.fail('disclosed old signal') });
    assert.deepEqual(JSON.parse(await readFile(report)).unconfirmed, [{ node: receiver.nodeAddress.toLowerCase(), status: 'not_authorized' }]);
    assert.equal(f.submissions.length, 1); assert.equal(f.polls.length, 0);
});

test('evidence unavailable at first read is retried; observed failure and expiry supply no hash', async t => {
    const { f, run, clock, report } = await setup(t, 3);
    let bytes, cid, polls = 0;
    await run({ transport: async (url, req) => {
        if (url.endsWith('/v1/jobs')) return fetch(url, req);
        const job = JSON.parse(req.body);
        if (job.target !== f.targets.correct) return Response.json({ requestId: job.requestId,
            status: job.target === f.targets.ipfs ? 'expired' : 'failed' });
        cid = f.jobs.get(job.requestId).result.cid;
        if (++polls === 1) { bytes = f.bytes.get(cid); f.bytes.delete(cid); } else f.bytes.set(cid, bytes);
        return fetch(url, req);
    } });
    const result = JSON.parse(await readFile(report));
    assert.equal(polls, 2); assert.equal(result.validated.length, 1);
    assert.deepEqual(result.unconfirmed.map(e => e.status), ['expired', 'failed']);
    assert.equal(f.submissions.length, 3); assert.equal(dayOf(clock.time), result.day);
});

test('cutoff after durable save but before dispatch cannot leak a POST', async t => {
    const { f, run, start, jobFile, report } = await setup(t);
    let calls = 0;
    await run({ now: () => existsSync(jobFile()) ? start + 3600_000 : start,
        transport: () => { calls++; throw new Error('network after cutoff'); } });
    assert.equal(calls, 0); assert.ok(existsSync(jobFile())); assert.equal(f.submissions.length, 0);
    assert.deepEqual(JSON.parse(await readFile(report)).unconfirmed.map(e => e.status), ['timeout']);
});

test('interruption after save but before dispatch intent cannot disclose a job by status either', async t => {
    const { f, opts, run, start, jobFile, report, noSigning } = await setup(t);
    const c = new AbortController();
    await assert.rejects(runMyceliumDays({ ...opts, signal: c.signal,
        now: () => { if (existsSync(jobFile())) c.abort(); return start; } }), stopped);
    assert.ok(existsSync(jobFile()));
    let requests = 0;
    await run({ signer: noSigning, transport: () => { requests++; throw new Error('unexpected request'); } });
    assert.equal(requests, 0); assert.equal(f.submissions.length, 0);
    assert.deepEqual(JSON.parse(await readFile(report)).unconfirmed.map(e => e.status), ['dispatch_unconfirmed']);
});

test('a receiver whose clock lags can accept the original signal and its expiry survives restart', async t => {
    const { opts, run, start, jobFile, noSigning } = await setup(t);
    await run({}, (_ms, c) => c.abort());
    const { job } = JSON.parse(await readFile(jobFile()));
    assert.equal(job.expiresAt, start + 25 * 3600_000);
    await validateJob(job, { target: job.target, allowedSigners: [opts.signer.address], now: start - 1000 });
    await run({ signer: noSigning });
    assert.deepEqual(JSON.parse(await readFile(jobFile())).job, job);
});

for (const status of [400, 403, 413, 415]) test(`POST refusal ${status} ends the slot without a status request`, async t => {
    const { opts, run, report } = await setup(t);
    const paths = [];
    await run({ transport: url => {
        paths.push(new URL(url).pathname);
        return new Response(null, { status });
    } });
    assert.equal(paths.length, 1);
    assert.deepEqual(paths, ['/v1/jobs']);
    assert.deepEqual(JSON.parse(await readFile(report)).unconfirmed,
        [{ node: opts.signer.address.toLowerCase(), status: 'refused' }]);
});

for (const status of [408, 409, 429, 503]) test(`ambiguous POST ${status} is observed, never resent`, async t => {
    const { run, report } = await setup(t);
    const paths = [];
    await run({ transport: async (url, req) => {
        paths.push(new URL(url).pathname);
        const admitted = await fetch(url, req);
        return url.endsWith('/v1/jobs') ? new Response(null, { status }) : admitted;
    } });
    assert.deepEqual(paths, ['/v1/jobs', '/v1/status']);
    assert.equal(JSON.parse(await readFile(report)).validated.length, 1);
});

test('a legacy day pinned to a name cannot sign or disclose a replacement address job', async t => {
    const { f, opts, run, day, start, noSigning, report } = await setup(t);
    const sender = opts.signer.address.toLowerCase(), { chainId, ledgerContract } = opts.settings;
    const identity = { sender, chainId, ledgerContract: ledgerContract.toLowerCase() };
    const journal = openDayJournal(opts.directory, identity);
    try {
        journal.create({ ...identity, version: 1, day, start, cutoff: start + 3600_000, interval: 30000,
            expiresAt: start + MAX_JOB_LIFETIME_MS - 86400_000,
            roster: [{ nodeAddress: sender, url: opts.roster[0].url, target: 'retired-name',
                mycelium: true, requestId: '00000000-0000-4000-8000-000000000001' }] });
    } finally { journal.close(); }
    await run({ signer: noSigning, transport: () => assert.fail('disclosed old signal') });
    assert.deepEqual(f.submissions, []);
    assert.deepEqual(JSON.parse(await readFile(report)).unconfirmed, [{ node: sender, status: 'not_authorized' }]);
});

test('a legacy six-day plan resumes observation with the unchanged signed envelope', async t => {
    const { f, opts, run, day, start, jobFile, noSigning, report } = await setup(t);
    const sender = opts.signer.address.toLowerCase(), { chainId, ledgerContract } = opts.settings;
    const identity = { sender, chainId, ledgerContract: ledgerContract.toLowerCase() };
    const expiresAt = start + MAX_JOB_LIFETIME_MS - 86400_000;
    const journal = openDayJournal(opts.directory, identity);
    try {
        journal.create({ ...identity, version: 1, day, start, cutoff: start + 3600_000, interval: 30000, expiresAt,
            roster: [{ nodeAddress: sender, url: opts.roster[0].url, target: sender,
                mycelium: true, requestId: '00000000-0000-4000-8000-000000000001' }] });
    } finally { journal.close(); }
    await run({}, (_ms, c) => c.abort());
    const bytes = await readFile(jobFile()), { job } = JSON.parse(bytes);
    assert.equal(job.expiresAt, expiresAt);
    await run({ signer: noSigning });
    assert.deepEqual(await readFile(jobFile()), bytes);
    assert.deepEqual(f.submissions, [job.requestId]); assert.deepEqual(f.polls, [job.requestId]);
    assert.equal(JSON.parse(await readFile(report)).validated.length, 1);
});

test('an offline operator can restore only a frozen report from an existing matching journal', async t => {
    const { opts, day, run, report, f } = await setup(t);
    const identity = { sender: opts.signer.address.toLowerCase(), chainId: opts.settings.chainId,
        ledgerContract: opts.settings.ledgerContract.toLowerCase() };
    const restore = (owner = identity) => restoreFrozenReport(opts.directory, day, owner);
    assert.throws(restore); assert.deepEqual(await readdir(opts.directory), []);
    await run({}, (_ms, c) => c.abort());
    assert.throws(restore, /No frozen/); assert.ok(!existsSync(report));
    await run();
    const bytes = await readFile(report);
    await rm(report);
    assert.throws(() => restore({ ...identity, sender: f.nodes[1].nodeAddress.toLowerCase() }), /identity changed/);
    assert.ok(!existsSync(report));
    restore(); restore();
    assert.deepEqual(await readFile(report), bytes);
    assert.equal(f.submissions.length, 1); assert.equal(f.polls.length, 1);
});

test('a frozen report is recovered byte-for-byte after its export acknowledgement is lost', async t => {
    const { f, opts, run, report, noSigning } = await setup(t);
    await run();
    const bytes = await readFile(report);
    await rm(report); f.bytes.clear();
    const db = new DatabaseSync(join(opts.directory, 'days.sqlite'));
    try { db.exec('UPDATE days SET exported=0'); } finally { db.close(); }
    await run({ signer: noSigning, roster: [], transport: () => assert.fail('reobserved a frozen day') });
    assert.deepEqual(await readFile(report), bytes); assert.equal(f.submissions.length, 1); assert.equal(f.polls.length, 1);
    await writeFile(report, '{}');
    await assert.rejects(runMyceliumDays(opts), /Frozen report differs/);
    assert.equal(await readFile(report, 'utf8'), '{}', 'conflicting artifact is not replaced');
});

test('older receiver state does not recreate a spent slot; damaged journal fails closed', async t => {
    const { f, opts, run, clock, start, noSigning, jobFile, report, day } = await setup(t, 2);
    const c = new AbortController();
    await assert.rejects(runMyceliumDays({ ...opts, signal: c.signal, transport: async (url, req) => {
        await fetch(url, req); c.abort(); throw c.signal.reason;
    } }), stopped);
    const dbPath = join(opts.directory, 'days.sqlite');
    function sql(fn) { const db = new DatabaseSync(dbPath); try { return fn(db); } finally { db.close(); } }
    const node = opts.roster[1].nodeAddress.toLowerCase();
    const old = sql(db => db.prepare('SELECT state FROM slots WHERE day=? AND node=?').get(day, node).state);
    await run({}, (_ms, ctrl) => ctrl.abort());
    assert.equal(f.submissions.length, 2);
    await rm(jobFile(1));
    sql(db => db.prepare('UPDATE slots SET state=? WHERE node=?').run(old, node));
    clock.time = start + 30000;
    await run({ signer: noSigning });
    assert.equal(f.submissions.length, 2);
    assert.deepEqual(JSON.parse(await readFile(report)).unconfirmed, [{ node, status: 'dispatch_unconfirmed' }]);
    sql(db => db.prepare("UPDATE days SET plan='{}'").run());
    await assert.rejects(runMyceliumDays(opts)); assert.equal(f.submissions.length, 2);
});
