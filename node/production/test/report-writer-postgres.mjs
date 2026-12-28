import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { keccak256 } from 'ethers';
import { createInboxClient } from '../src/inbox/http.mjs';
import { logCheckpointedCid } from '../src/inbox/processor.mjs';
import { digest, executionIdentity } from '../src/inbox/protocol.mjs';
import { runOne } from '../src/inbox/worker.mjs';
import { verifyLedgerSnapshot } from '../src/ledger-evidence.mjs';
import { runMyceliumDays } from '../src/mycelium/days.mjs';
import { openDayJournal } from '../src/mycelium/journal.mjs';
import { recoverReport } from '../src/mycelium/recover-report.mjs';
import { readReportSlot } from '../src/mycelium/report-slot.mjs';
import { completeFrozenReport, logFrozenReport } from '../src/mycelium/report-writer.mjs';
import { receiptBlockCid } from '../src/retrieval-attestation.mjs';
import { createLocalSigner } from '../src/signer.mjs';
import { services } from './fixtures/mycelium-services.mjs';

// Both writer processes use multipart HTTP. Only an add populates the chain/reader fixture's block map.
async function servePins(t, f, traffic) {
    const base = f.config.ipfs.url;
    const server = createServer(async (req, res) => {
        try {
            assert.equal(req.method, 'POST');
            const url = new URL(req.url, base);
            if (url.pathname === '/rpc') {
                const body = await new Response(req).text(); traffic.push(JSON.parse(body).method);
                const reply = await f.transport(f.config.rpc.url, { body });
                res.writeHead(reply.status).end(await reply.text()); return;
            }
            traffic.push(url.pathname);
            if (url.pathname === '/api/v0/cat') {
                const bytes = f.bytes.get(url.searchParams.get('arg'));
                res.writeHead(bytes ? 200 : 404).end(bytes); return;
            }
            assert.equal(url.pathname, '/api/v0/add');
            assert.deepEqual(['pin', 'raw-leaves', 'wrap-with-directory', 'chunker', 'hash'].map(key => url.searchParams.get(key)),
                ['true', 'true', 'false', 'size-1048576', 'sha2-256']);
            const body = await new Response(req, { headers: req.headers }).formData();
            const reply = await f.transport(url.href, { body });
            res.writeHead(reply.status).end(await reply.text());
        } catch { res.writeHead(400).end(); }
    });
    server.listen(0, '127.0.0.1'); await once(server, 'listening');
    t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
    return `http://127.0.0.1:${server.address().port}`;
}

export async function setupReportWriter(t, { newStore, serve }, identity, { backlogDays = 0, legacy = false } = {}) {
    const f = await services(t, identity), { config, reporter } = f;
    // The real inbox checks signed job expiry against wall time. Advance the day fixture from today.
    const firstDay = new Date().toISOString().slice(0, 10), start = Date.parse(firstDay) + backlogDays * 86400_000;
    const day = new Date(start).toISOString().slice(0, 10);
    const execution = executionIdentity(config, reporter.address);
    const owner = { sender: execution.nodeAddress, chainId: config.chainId, ledgerContract: execution.ledgerContract };
    const store = await newStore({ execution, myceliumReportWrites: true, allowedSigners: [reporter.address] }), { target } = store.config;
    const service = await serve(store), { api } = service;
    const root = await mkdtemp(join(tmpdir(), 'report-cut-')), directory = join(root, 'journal');
    t.after(() => rm(root, { recursive: true, force: true }));
    await mkdir(directory, { mode: 0o700 });
    // Leave the original signed self-signal in the real inbox through the observation cutoff.
    const roster = [{ ...f.nodes[0], url: service.url + '/v1/jobs' }];
    async function freeze(at, transport) {
        let now = at;
        const c = new AbortController();
        await assert.rejects(runMyceliumDays({ directory, roster, localQueue: target, settings: f.settings, now: () => now, transport,
            signer: { address: reporter.address, signMessage: value => reporter.signMessage(value) }, signal: c.signal,
            sleep: () => { if (now === at) now += 3600000; else c.abort(); } }), { name: 'AbortError' });
    }
    // A refused signal leaves a real frozen day but no queued job at the receiver.
    if (backlogDays) await freeze(Date.parse(firstDay), async () => Response.json({ error: 'refused' }, { status: 403 }));
    await freeze(start);
    const frozen = await readFile(join(directory, 'reports', day + '.json'), 'utf8');
    assert.equal(JSON.parse(frozen).unconfirmed[0].status, 'timeout');
    const cid = receiptBlockCid(Buffer.from(frozen));
    assert.ok(frozen.endsWith('\n')); assert.equal(f.bytes.has(cid), false);
    const traffic = [];
    config.ipfs = { ...config.ipfs, url: await servePins(t, f, traffic), maxRetries: 2 };
    const path = join(directory, 'days.sqlite'), backup = join(root, 'before.sqlite');
    if (legacy) {
        // Recreate the old checked plan envelope without changing the frozen bytes.
        const db = new DatabaseSync(path);
        try {
            const { data } = JSON.parse(db.prepare('SELECT plan FROM days WHERE day=?').get(day).plan);
            assert.equal(data.localQueue, target);
            delete data.localQueue;
            data.roster[0].target = target;
            db.prepare('UPDATE days SET plan=? WHERE day=?').run(JSON.stringify({ data, checksum: digest([day, data]) }), day);
        } finally { db.close(); }
    }
    await copyFile(path, backup); // All SQLite owners are closed at this cut.
    const { job } = JSON.parse(await readFile(join(directory, 'jobs', `${day}-${execution.nodeAddress}`, 'job.json'), 'utf8'));
    assert.equal((await store.status(job)).attempts, 0);
    const open = () => openDayJournal(directory, owner, { existingOnly: true });
    const recover = journal => recoverReport({ api, target, execution, limits: config.limits, local: journal.reportAttempt() });
    const report = async () => (await readReportSlot(store, execution, day)).report;
    return { f, firstDay, day, cid, execution, owner, store, service, roster, traffic, writer: { api, target, settings: f.settings }, root, directory, path, backup, job, open, recover, report, frozen };
}

export async function killWriter(t, s, cut) {
    const trace = join(s.root, 'cut.trace');
    const child = fork(new URL('./fixtures/report-checkpoint-crash.mjs', import.meta.url), [], {
        serialization: 'advanced', stdio: ['ignore', 'ignore', 'pipe', 'ipc'], execArgv: [],
    });
    const exited = once(child, 'exit');
    let stderr = '', timedOut = false, rpcError;
    child.stderr.on('data', chunk => { stderr += chunk; });
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, 12000);
    t.after(() => { clearTimeout(timer); child.kill('SIGKILL'); });
    child.on('message', async rpc => {
        try {
            if (rpc.method === 'eth_getTransactionCount') {
                assert.deepEqual(s.traffic, ['/api/v0/add', '/api/v0/cat']);
                assert.deepEqual(s.f.bytes.get(s.cid), Buffer.from(s.frozen));
            }
            const reply = await s.f.transport(s.f.config.rpc.url, { body: JSON.stringify(rpc) });
            if (cut === 'broadcast-reply' && rpc.method === 'eth_sendRawTransaction') {
                child.kill('SIGKILL'); // Chain fixture accepted the original bytes; do not acknowledge.
            } else child.send(await reply.json());
        } catch (error) { rpcError = error; child.kill('SIGKILL'); }
    });
    child.send({ cut, directory: s.directory, day: s.day, owner: s.owner, trace, url: s.service.url,
        workerToken: s.service.workerToken, target: s.writer.target, config: s.f.config, settings: s.f.settings, key: s.f.reporter.privateKey });
    const status = await exited;
    clearTimeout(timer);
    assert.ifError(rpcError); assert.equal(timedOut, false);
    assert.deepEqual(status, [null, 'SIGKILL'], stderr);
    const marks = (await readFile(trace, 'utf8')).trimEnd().split('\n');
    const hashes = marks.filter(mark => /^0x[0-9a-f]{64}$/.test(mark));
    assert.equal(hashes.length, 1);
    assert.deepEqual(marks, cut === 'broadcast-reply' ? hashes : [...hashes, cut]);
    return { hash: hashes[0], signs: hashes.length, signal: status[1] };
}

// Cut the downstream TCP reply only after the actual inbox has committed and replied.
async function interruptReply(t, service, phase, fault, requests) {
    const server = createServer(async (req, res) => {
        try {
            requests.push(req.url);
            const chunks = []; for await (const chunk of req) chunks.push(chunk);
            const upstream = await fetch(service.url + req.url, { method: 'POST', redirect: 'error', body: Buffer.concat(chunks),
                headers: { 'content-type': 'application/json', authorization: req.headers.authorization } });
            const ack = await upstream.json();
            if (req.url === '/v1/worker/report/' + phase && upstream.ok) {
                if (fault === 'disconnect') { res.destroy(); return; }
                // Keep a valid 200 and the same identity, but remove evidence of this exact write.
                if (fault === 'error alongside success') ack.error = 'unavailable';
                else if (phase === 'publish') ack.content = 'YQ==';
                else if (phase === 'reserve') ack.reserved = 'true';
                else if (phase === 'checkpoint') ack.saved = '0x' + 'ab'.repeat(32);
                else if (phase === 'complete') ack.status = 'failed';
            }
            res.writeHead(upstream.status, { 'content-type': 'application/json' }).end(JSON.stringify(ack));
        } catch { res.destroy(); }
    });
    server.listen(0, '127.0.0.1'); await once(server, 'listening');
    t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
    return createInboxClient(`http://127.0.0.1:${server.address().port}`, service.workerToken);
}

export async function reportWriterCases(t, harness) {
    await t.test('report mutations require a consenting Ledger target and the exact worker credentials and fields', async t => {
        const s = await setupReportWriter(t, harness), { api, publicApi } = s.service, { target } = s.writer;
        const body = { target, execution: s.execution, day: s.day, cid: s.cid };
        const journal = s.open();
        try {
            // Missing capability (an older inbox) and explicit refusal both stop the writer before any upload or RPC.
            for (const flag of [undefined, false, 'true']) {
                await assert.rejects(logFrozenReport({ journal, day: s.day, target, config: s.f.config, settings: s.f.settings, signer: { address: s.f.reporter.address },
                    api: async (path, b) => { assert.equal(path, '/v1/worker/report'); return { ...await api(path, b), writesEnabled: flag }; },
                    fetch: () => assert.fail('unexpected upload or signing RPC') }), /not enabled/);
            }
            for (const [phase, payload] of [['reserve', { previous: null, claimRevision: '0' }], ['checkpoint', { transaction: {} }], ['complete', { result: {} }]]) {
                const path = '/v1/worker/report/' + phase, req = { ...body, ...payload };
                await assert.rejects(publicApi(path, req), { status: 401 });
                s.store.config.myceliumReportWrites = false;
                assert.equal((await api('/v1/worker/report', { target, execution: s.execution, day: s.day })).writesEnabled, false);
                await assert.rejects(api(path, req), { status: 403 });
                s.store.config.myceliumReportWrites = true;
                for (const [change, status] of [[{ target: 'other' }, 409], [{ execution: { ...s.execution, chainId: 1 } }, 409],
                    [{ cid: 'not-a-cid' }, 400], [{ day: '2030-02-30' }, 400], [{ unexpected: 1 }, 400]]) {
                    await assert.rejects(api(path, { ...req, ...change }), { status });
                }
                await assert.rejects(api(path, body), { status: 400 });
            }
            assert.equal(await s.report(), null); assert.equal(journal.reportAttempt(), null);
            assert.equal(s.f.bytes.size, 0); assert.equal(s.f.broadcasts.length, 0); assert.equal((await s.store.status(s.job)).attempts, 0);
        } finally { journal.close(); }
    });
    for (const fault of ['disconnect', 'wrong acknowledgement', 'error alongside success']) for (const phase of ['publish', 'reserve', 'checkpoint', 'complete']) {
        await t.test(`${fault} after HTTP report ${phase} commit`, async t => {
            const s = await setupReportWriter(t, harness), { config } = s.f, requests = [];
            const api = await interruptReply(t, s.service, phase, fault, requests);
            const signer = createLocalSigner(s.f.reporter.privateKey); let signs = 0;
            const options = { ...s.writer, api, config, day: s.day, signer: { address: signer.address,
                signTransaction(...args) { signs++; return signer.signTransaction(...args); } },
            fetch: (url, req) => url.startsWith(config.ipfs.url + '/') ? fetch(url, req) : s.f.transport(url, req) };
            let journal = s.open();
            try {
                await assert.rejects(logFrozenReport({ ...options, journal }), fault === 'disconnect' ? /fetch failed/ : /acknowledgement/);
                journal.close(); journal = s.open();
                const order = ['publish', 'reserve', 'checkpoint', 'complete'];
                const phases = order.slice(0, order.indexOf(phase) + 1);
                assert.deepEqual(requests, ['/v1/worker/report', '/v1/worker/inspect', ...phases.map(p => '/v1/worker/report/' + p)]);
                const row = await s.report(), local = journal.reportAttempt();
                if (phase === 'publish') {
                    assert.equal(row, null); assert.equal(local, null);
                    assert.equal(signs, 0); assert.equal(s.f.broadcasts.length, 0);
                    return;
                }
                assert.equal(row.cid, s.cid); assert.equal(row.completed, phase === 'complete');
                if (phase === 'reserve') {
                    assert.equal(row.transaction, null); assert.equal(local, null); await assert.rejects(s.recover(journal), /checkpoints/);
                } else {
                    const original = await s.recover(journal);
                    assert.equal(original.transaction.transactionHash, local.transactionHash); assert.equal(original.completed, row.completed);
                }
                await assert.rejects(logFrozenReport({ ...options, journal, api: s.writer.api }), /checkpoints|original signed report/);
                assert.equal(signs, phase === 'reserve' ? 0 : 1);
                assert.equal(s.f.broadcasts.length, phase === 'complete' ? 1 : 0);
                if (row.completed) assert.equal(s.f.broadcasts[0].hash, local.transactionHash);
                else assert.equal((await s.writer.api('/v1/worker/claim', { target: s.writer.target, execution: s.execution })).work, null);
                const self = await s.store.status(s.job); assert.deepEqual([self.status, self.attempts], ['queued', 0]);
                t.diagnostic(JSON.stringify({ fault, phase, signs, broadcasts: s.f.broadcasts.length, completed: row.completed, selfAttempts: self.attempts }));
            } finally { journal.close(); }
        });
    }
    for (const cut of ['inside-sqlite', 'after-sqlite', 'inbox-reply', 'broadcast-reply']) {
        await t.test('hard process death: ' + cut, async t => {
            const s = await setupReportWriter(t, harness), { config } = s.f;
            const { hash, signs, signal } = await killWriter(t, s, cut);
            const journal = s.open(); // New process owner; OS released the exclusive lock.
            const local = journal.reportAttempt(), remote = await s.report();
            const hasLocal = cut !== 'inside-sqlite', hasRemote = ['inbox-reply', 'broadcast-reply'].includes(cut);
            const sends = cut === 'broadcast-reply' ? 1 : 0;
            const keyless = { address: s.f.reporter.address };
            try {
                assert.deepEqual(local, hasLocal ? { day: s.day, frozen: s.frozen, transactionHash: hash } : null);
                assert.equal(remote.cid, s.cid); assert.equal(remote.completed, false);
                assert.equal(remote.transaction?.transactionHash ?? null, hasRemote ? hash : null);
                assert.equal(await s.store.claim(s.execution), null);
                assert.equal((await s.store.status(s.job)).attempts, 0);
                if (hasRemote) {
                    const original = await s.recover(journal);
                    assert.deepEqual(original.transaction, remote.transaction);
                    assert.equal(keccak256(original.transaction.rawTransaction), hash);
                    if (sends) {
                        const result = await logCheckpointedCid({ cid: s.cid, transaction: original.transaction, signer: keyless,
                            config, save: () => assert.fail('second checkpoint'), fetch: (url, req) => {
                                assert.notEqual(JSON.parse(req.body).method, 'eth_getBalance', 'reconcile the saved hash even when unfunded');
                                return s.f.transport(url, req);
                            } });
                        assert.equal(result.status, 'logged');
                        const post = { target: s.writer.target, execution: s.execution, day: s.day, cid: s.cid, result };
                        const finish = () => completeFrozenReport({ ...s.writer, scope: { target: post.target, execution: s.execution, day: s.day, cid: s.cid }, frozen: local.frozen, result });
                        const bytes = s.f.bytes.get(s.cid); s.f.bytes.delete(s.cid);
                        await assert.rejects(finish(), /exact frozen report/);
                        assert.equal((await s.report()).completed, false);
                        s.f.bytes.set(s.cid, bytes);
                        const block = s.f.blocks.get(s.f.receipts.get(hash).blockNumber), canonical = block.hash;
                        block.hash = '0x' + '12'.repeat(32);
                        await assert.rejects(finish(), /original direct Ledger/);
                        assert.equal((await s.report()).completed, false);
                        block.hash = canonical;
                        const ack = await finish();
                        assert.deepEqual(ack, { target: post.target, day: s.day, cid: s.cid, completed: hash, status: 'logged' });
                        assert.deepEqual(await finish(), ack);
                        await assert.rejects(s.writer.api('/v1/worker/report/complete', { ...post,
                            result: { ...result, status: 'failed', error: 'transaction_reverted' } }), { status: 409 });
                        assert.equal((await s.recover(journal)).completed, true);
                        assert.equal(s.f.broadcasts[0].serialized, original.transaction.rawTransaction);
                    }
                } else await assert.rejects(s.recover(journal), /checkpoints/);
                await assert.rejects(logFrozenReport({ journal, day: s.day, ...s.writer, config, signer: keyless,
                    fetch: () => assert.fail('fresh RPC after ambiguous attempt') }), /checkpoints|original signed report/);
                assert.equal(s.f.broadcasts.length, sends);
                t.diagnostic(JSON.stringify({ cut, signal, signs, hash, cid: s.cid, frozenBytes: Buffer.byteLength(s.frozen),
                    localHash: local?.transactionHash ?? null, inboxHash: remote.transaction?.transactionHash ?? null,
                    broadcasts: s.f.broadcasts.length, queuedAttempts: (await s.store.status(s.job)).attempts }));
            } finally { journal.close(); }
            if (sends) {
                // A one-sided restore after recorded completion may hide the latest witness, not authorize a new day.
                await copyFile(s.backup, s.path);
                const old = s.open();
                try {
                    assert.equal(old.reportAttempt(), null);
                    await assert.rejects(s.recover(old), /checkpoints/);
                    await assert.rejects(logFrozenReport({ journal: old, day: s.day, ...s.writer, config, signer: keyless,
                        fetch: () => assert.fail('RPC from rolled-back journal') }), /checkpoints/);
                    assert.equal((await s.report()).transaction.transactionHash, hash);
                } finally { old.close(); }
            }
        });
    }
    await t.test('wrong inbox target or busy ordinary writer cannot sign a frozen day', async t => {
        const s = await setupReportWriter(t, harness), journal = s.open(), { config } = s.f;
        const wrong = await harness.newStore({ execution: s.execution });
        const options = { day: s.day, journal, config, settings: s.f.settings, signer: { address: s.f.reporter.address }, fetch: () => assert.fail('writer RPC') };
        try {
            await assert.rejects(logFrozenReport({ ...options, api: (await harness.serve(wrong)).api, target: wrong.config.target }), /target/);
            assert.equal((await readReportSlot(wrong, s.execution, s.day)).report, null);
            assert.equal((await s.store.claim(s.execution)).requestId, s.job.requestId);
            assert.equal(await logFrozenReport({ ...options, ...s.writer }), null);
            assert.equal(await s.report(), null); assert.equal(journal.reportAttempt(), null);
        } finally { journal.close(); }
    });
    for (const [fault, error, calls] of [
        ['changed source', /journal CID/, []],
        ['lost add reply', /503/, ['add']], ['wrong CID', /different CID/, ['add']],
        ['changed bytes', /IPFS bytes differ/, ['add', 'cat']],
        ['writer RPC unavailable', /503/, ['add', 'cat', 'eth_chainId']],
        ['wrong writer chain', /Ledger configuration mismatch/, ['add', 'cat', 'eth_chainId']],
        ['no Ledger code', /Ledger configuration mismatch/, ['add', 'cat', 'eth_chainId', 'eth_getCode']],
        ['unavailable balance', /503/, ['add', 'cat', 'eth_chainId', 'eth_getCode', 'eth_getBalance']],
    ]) {
        await t.test('before report reservation: ' + fault, async t => {
            const s = await setupReportWriter(t, harness), journal = s.open(), { config } = s.f, seen = [];
            let signs = 0;
            if (fault === 'changed source') {
                const original = journal.freshReport(s.day, s.execution, s.writer.target);
                journal.freshReport = () => ({ ...original, frozen: original.frozen.trimEnd() });
            }
            try {
                const write = logFrozenReport({ journal, day: s.day, ...s.writer, config,
                    signer: { address: s.f.reporter.address, signTransaction() { signs++; assert.fail('unexpected signature'); } },
                    fetch: async (url, req) => {
                        if (url === config.rpc.url) {
                            const { method, id } = JSON.parse(req.body); seen.push(method);
                            assert.ok(['eth_chainId', 'eth_getCode', 'eth_getBalance'].includes(method), 'unexpected transaction preparation');
                            if (fault === 'writer RPC unavailable' || method === 'eth_getBalance') return new Response(null, { status: 503 });
                            if (fault === 'wrong writer chain' || (fault === 'no Ledger code' && method === 'eth_getCode')) {
                                return Response.json({ jsonrpc: '2.0', id, result: method === 'eth_chainId' ? '0x1' : '0x' });
                            }
                            return s.f.transport(url, req);
                        }
                        assert.ok(url.startsWith(config.ipfs.url + '/api/v0/'));
                        assert.equal(req.redirect, 'error');
                        const op = new URL(url).pathname.split('/').pop(); seen.push(op);
                        const reply = await fetch(url, req);
                        assert.ok(reply.ok);
                        if (op === 'add') {
                            if (fault === 'lost add reply') return new Response(null, { status: 503 });
                            if (fault === 'wrong CID') return Response.json({ Hash: receiptBlockCid(Buffer.from(s.frozen.trimEnd())) });
                            if (fault === 'changed bytes') s.f.bytes.get(s.cid).subarray(-1).fill(0x20); // Same JSON and length, different last byte.
                        }
                        return reply;
                    } });
                await assert.rejects(write, error);
                assert.deepEqual(seen, calls); assert.equal(signs, 0); assert.equal(s.f.broadcasts.length, 0);
                const slot = await s.report();
                assert.equal((await s.store.status(s.job)).attempts, 0);
                if (calls.includes('eth_chainId')) {
                    const { work } = await s.writer.api('/v1/worker/claim', { target: s.writer.target, execution: s.execution });
                    const claimedOriginal = work?.requestId === s.job.requestId, { attempts } = await s.store.status(s.job);
                    t.diagnostic(JSON.stringify({ fault, reserved: slot !== null, claimedOriginal, attempts, signs, broadcasts: s.f.broadcasts.length }));
                    assert.deepEqual([claimedOriginal, attempts], [true, 1]);
                }
                assert.equal(journal.reportAttempt(), null); assert.equal(slot, null);
            } finally { journal.close(); }
        });
    }
    // The fixture estimates 32768 gas. The shared preparer buffers it to 39322 at 3 wei/gas.
    const cost = 39322n * 3n;
    for (const balance of [0n, cost - 1n, cost]) {
        await t.test(`report quote with ${balance} wei pending leaves ordinary work available`, async t => {
            const s = await setupReportWriter(t, harness), journal = s.open(), { config, reporter } = s.f;
            const signer = createLocalSigner(reporter.privateKey);
            let signs = 0, reads = 0;
            try {
                const write = logFrozenReport({ ...s.writer, day: s.day, journal, config,
                    signer: { address: signer.address, async signTransaction(...args) {
                        signs++;
                        assert.equal((await s.report()).transaction, null, 'reserve before signing');
                        return signer.signTransaction(...args);
                    } },
                    fetch: (url, req) => {
                        if (url !== config.rpc.url) return fetch(url, req);
                        const { method, params, id } = JSON.parse(req.body);
                        if (method !== 'eth_getBalance') return s.f.transport(url, req);
                        assert.deepEqual(params, [s.execution.nodeAddress, 'pending']);
                        reads++;
                        return Response.json({ jsonrpc: '2.0', id, result: '0x' + balance.toString(16) });
                    } });
                if (balance < cost) await assert.rejects(write, /insufficient gas balance/);
                else assert.equal((await write).status, 'logged');
                const slot = await s.report(), work = await s.store.claim(s.execution);
                const { attempts } = await s.store.status(s.job);
                t.diagnostic(JSON.stringify({ balance: String(balance), reads, signs, reserved: !!slot, attempts }));
                assert.equal(reads, 1);
                assert.equal(signs, balance < cost ? 0 : 1);
                assert.equal(s.f.broadcasts.length, signs);
                assert.equal(work?.requestId, s.job.requestId);
                assert.equal(attempts, 1);
                if (balance < cost) {
                    assert.equal(slot, null);
                    assert.equal(journal.reportAttempt(), null);
                } else assert.equal(slot.completed, true);
            } finally { journal.close(); }
        });
    }
    for (const field of ['nonce', 'gasLimit', 'maxFeePerGas', 'maxPriorityFeePerGas']) {
        await t.test('reject a signature for the right CID but a different ' + field, async t => {
            const s = await setupReportWriter(t, harness), journal = s.open(), { config, reporter } = s.f;
            const signer = createLocalSigner(reporter.privateKey);
            let signs = 0;
            try {
                await assert.rejects(logFrozenReport({ ...s.writer, day: s.day, journal, config,
                    signer: { address: signer.address, signTransaction(tx) {
                        signs++;
                        const changed = field === 'nonce' ? tx.nonce + 1 : tx[field] + 1n;
                        return signer.signTransaction({ ...tx, [field]: changed });
                    } },
                    fetch: (url, req) => url === config.rpc.url ? s.f.transport(url, req) : fetch(url, req),
                }), /signed transaction differs from the report quote/);
                assert.equal(signs, 1);
                assert.equal(journal.reportAttempt(), null);
                assert.equal((await s.report()).transaction, null);
                assert.equal(s.f.broadcasts.length, 0);
                assert.equal(await s.store.claim(s.execution), null, 'the signer may already have signed');
            } finally { journal.close(); }
        });
    }
    for (const finish of [false, true]) {
        await t.test(`a job ${finish ? 'completed during the quote' : 'claimed during pinning'} invalidates the report`, async t => {
            const s = await setupReportWriter(t, harness), journal = s.open(), { config, reporter } = s.f;
            const signer = createLocalSigner(reporter.privateKey);
            let raced = false;
            try {
                await assert.rejects(logFrozenReport({ ...s.writer, day: s.day, journal, config,
                    signer: { address: signer.address, signTransaction: () => assert.fail('stale quote signed') },
                    fetch: async (url, req) => {
                        const rpc = url === config.rpc.url;
                        const response = rpc ? await s.f.transport(url, req) : await fetch(url, req);
                        if (!finish && !rpc && new URL(url).pathname === '/api/v0/add') {
                            assert.equal((await s.store.claim(s.execution)).requestId, s.job.requestId);
                            raced = true;
                        } else if (finish && rpc && JSON.parse(req.body).method === 'eth_estimateGas') {
                            assert.equal(await runOne({ ...s.writer, config: { ...config, operationTimeoutMs: 10000 },
                                signer, allowedSigners: [reporter.address],
                                fetch: (u, r) => u === config.rpc.url ? s.f.transport(u, r) : fetch(u, r) }), true);
                            raced = true;
                        }
                        return response;
                    } }), /Inbox work changed/);
                const ordinary = await s.store.status(s.job);
                assert.equal(raced, true);
                assert.equal(ordinary.status, finish ? 'logged' : 'processing');
                assert.equal(ordinary.attempts, 1);
                assert.equal(s.f.broadcasts.length, finish ? 1 : 0);
                assert.equal(journal.reportAttempt(), null);
                assert.equal(await s.report(), null);
            } finally { journal.close(); }
        });
    }
    await t.test('a next-day quote above the lowered cap leaves the queue available', async t => {
        const s = await setupReportWriter(t, harness, undefined, { backlogDays: 1 }), journal = s.open(), { config, reporter } = s.f;
        const write = (day, signer) => logFrozenReport({ ...s.writer, day, journal, config, signer,
            fetch: (url, req) => url === config.rpc.url ? s.f.transport(url, req) : fetch(url, req) });
        try {
            const { transactionHash } = await write(s.firstDay, createLocalSigner(reporter.privateKey));
            config.limits.feePerGas = 1n;
            await assert.rejects(write(s.day, { address: reporter.address, signTransaction: () => assert.fail('signature above cap') }), /exceeds limits\.feePerGas/);
            assert.deepEqual(await s.report(), { day: s.firstDay });
            assert.equal(journal.reportAttempt().transactionHash, transactionHash);
            assert.equal((await s.store.claim(s.execution)).requestId, s.job.requestId);
            assert.equal((await s.store.status(s.job)).attempts, 1);
            assert.deepEqual(s.f.broadcasts.map(tx => [tx.hash, tx.maxFeePerGas]), [[transactionHash, 3n]]);
        } finally { journal.close(); }
    });
    for (const outcome of ['confirmed revert', 'revert in displaced block', 'reader sees success']) {
        await t.test('report writer checks a failed transaction before releasing its slot: ' + outcome, async t => {
            const s = await setupReportWriter(t, harness), { config } = s.f, journal = s.open();
            try {
                const write = logFrozenReport({ ...s.writer, day: s.day, journal, config, signer: createLocalSigner(s.f.reporter.privateKey),
                    fetch: async (url, req) => {
                        if (url.startsWith(config.ipfs.url + '/')) return fetch(url, req);
                        const reply = await s.f.transport(url, req), { method } = JSON.parse(req.body);
                        if (method === 'eth_sendRawTransaction') {
                            const receipt = s.f.receipts.get(journal.reportAttempt().transactionHash);
                            if (outcome !== 'reader sees success') Object.assign(receipt, { status: '0x0', logs: [] });
                            if (outcome === 'revert in displaced block') s.f.blocks.get(receipt.blockNumber).hash = '0x' + '21'.repeat(32);
                            s.f.bytes.delete(s.cid); // No successful report event or content is required to prove a revert.
                        } else if (method === 'eth_getTransactionReceipt' && outcome === 'reader sees success') {
                            const body = await reply.json();
                            if (body.result) Object.assign(body.result, { status: '0x0', logs: [] });
                            return Response.json(body);
                        }
                        return reply;
                    } });
                if (outcome === 'confirmed revert') {
                    assert.deepEqual(await write, { status: 'failed', error: 'transaction_reverted', cid: s.cid,
                        transactionHash: journal.reportAttempt().transactionHash });
                } else await assert.rejects(write, /Cannot verify the original reverted/);
                assert.equal((await s.report()).completed, outcome === 'confirmed revert');
                assert.equal(s.f.broadcasts.length, 1); assert.equal((await s.store.status(s.job)).attempts, 0);
            } finally { journal.close(); }
        });
    }
    for (const fault of ['missing content', 'ambiguous event', 'changed block', 'different transaction at index']) {
        await t.test('do not acknowledge a mined report without readback: ' + fault, async t => {
            const s = await setupReportWriter(t, harness), { config } = s.f, journal = s.open();
            try {
                await assert.rejects(logFrozenReport({ ...s.writer, day: s.day, journal, config,
                    signer: createLocalSigner(s.f.reporter.privateKey), fetch: async (url, req) => {
                        if (url.startsWith(config.ipfs.url + '/')) return fetch(url, req);
                        const reply = await s.f.transport(url, req);
                        if (JSON.parse(req.body).method === 'eth_sendRawTransaction') {
                            const receipt = s.f.receipts.get(journal.reportAttempt().transactionHash);
                            if (fault === 'missing content') s.f.bytes.delete(s.cid);
                            if (fault === 'ambiguous event') receipt.logs.push({ ...receipt.logs[0], logIndex: '0x1' });
                            if (fault === 'changed block') s.f.blocks.get(receipt.blockNumber).hash = '0x' + '12'.repeat(32);
                            if (fault === 'different transaction at index') s.f.blocks.get(receipt.blockNumber).transactions[0] = '0x' + '21'.repeat(32);
                        }
                        return reply;
                    } }), /Cannot verify/);
                const row = await s.report(); assert.equal(row.completed, false);
                assert.equal(row.transaction.transactionHash, journal.reportAttempt().transactionHash);
                assert.deepEqual(s.f.broadcasts.map(tx => tx.hash), [row.transaction.transactionHash]);
                assert.equal((await s.writer.api('/v1/worker/claim', { target: s.writer.target, execution: s.execution })).work, null);
                assert.equal((await s.store.status(s.job)).attempts, 0);
            } finally { journal.close(); }
        });
    }
    for (const failure of ['SQLite abort', 'PostgreSQL rollback', 'none']) {
        await t.test('fresh ordered report: ' + failure, async t => {
            const s = await setupReportWriter(t, harness), { config } = s.f;
            if (failure === 'SQLite abort') {
                const db = new DatabaseSync(s.path);
                try { db.exec(`CREATE TRIGGER fault AFTER UPDATE OF report_attempt ON days BEGIN SELECT RAISE(ABORT,'local write failed'); END`); }
                finally { db.close(); }
            }
            const journal = s.open(), signer = createLocalSigner(s.f.reporter.privateKey);
            let signs = 0, writes = 0;
            const sent = [], pins = [], locked = s.store.locked.bind(s.store);
            s.store.locked = fn => locked(async db => {
                const write = ++writes; // Fresh reservation, signed checkpoint, completion.
                const result = await fn(db);
                if (write === 2 && failure === 'PostgreSQL rollback') throw new Error('inbox write failed');
                return result;
            });
            try {
                const write = () => logFrozenReport({ journal, day: s.day, ...s.writer, config,
                    signer: { address: signer.address, signTransaction(...args) { signs++; return signer.signTransaction(...args); } },
                    fetch: async (url, req) => {
                        if (url.startsWith(config.ipfs.url + '/api/v0/')) {
                            pins.push(new URL(url).pathname); return fetch(url, req);
                        }
                        const { method, params } = JSON.parse(req.body);
                        if (method === 'eth_sendRawTransaction') sent.push([keccak256(params[0]), journal.reportAttempt()?.transactionHash,
                            (await s.report()).transaction?.rawTransaction === params[0]]);
                        return s.f.transport(url, req);
                    } });
                if (failure === 'none') {
                    const { status, transactionHash } = await write();
                    assert.equal(status, 'logged'); assert.equal((await s.recover(journal)).completed, true);
                    const { report, content } = await verifyLedgerSnapshot({ transactionHash, logIndex: 0,
                        nodeAddress: s.execution.nodeAddress }, s.f.settings, { returnContent: true });
                    assert.equal(report.status, 'verified', report.reason); assert.equal(report.cid, s.cid);
                    assert.deepEqual(content, Buffer.from(s.frozen));
                    assert.equal(writes, 3);
                    assert.deepEqual(sent, [[transactionHash, transactionHash, true]]);
                    assert.equal(s.f.broadcasts.length, 1);
                    // The same signer may now process its original queued signal, without resubmission.
                    assert.equal(await runOne({ ...s.writer, config: { ...config, operationTimeoutMs: 10000 }, signer, allowedSigners: [s.f.reporter.address],
                        fetch: (url, req) => url.startsWith(config.ipfs.url + '/') ? fetch(url, req) : s.f.transport(url, req) }), true);
                    const ordinary = await s.store.status(s.job);
                    assert.equal(ordinary.status, 'logged'); assert.equal(ordinary.attempts, 1);
                    assert.deepEqual(s.f.broadcasts.map(tx => [tx.hash, tx.nonce]), [[transactionHash, 0], [ordinary.transactionHash, 1]]);
                } else {
                    await assert.rejects(write(), failure === 'SQLite abort' ? /local write failed/ : { status: 503 });
                    assert.equal(writes, failure === 'SQLite abort' ? 1 : 2);
                    assert.equal(Boolean(journal.reportAttempt()), failure === 'PostgreSQL rollback');
                    assert.equal((await s.report()).transaction, null);
                    await assert.rejects(s.recover(journal), /checkpoints/);
                    await assert.rejects(write(), /checkpoints/);
                    assert.deepEqual(sent, []); assert.equal(s.f.broadcasts.length, 0);
                    assert.equal(await s.store.claim(s.execution), null);
                    assert.equal((await s.store.status(s.job)).attempts, 0);
                }
                assert.deepEqual(pins, ['/api/v0/add', '/api/v0/cat']);
                assert.equal(signs, 1);
            } finally { s.store.locked = locked; journal.close(); }
        });
    }
}
