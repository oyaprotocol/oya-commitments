import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { retention, upgradeRetention } from '../src/replication/retention.mjs';

const day = 86_400_000;

function fixture(t, messages) {
    const dir = mkdtempSync(join(tmpdir(), 'retention-'));
    const path = join(dir, 'fixture.sqlite');
    let db = new DatabaseSync(path);
    t.after(() => { db.close(); rmSync(dir, { recursive: true }); });
    db.exec(`CREATE TABLE cursor (identity TEXT NOT NULL) STRICT;
             INSERT INTO cursor VALUES ('v1');
             CREATE TABLE events (block INTEGER, logIndex INTEGER, state TEXT DEFAULT 'pending',
                 UNIQUE(block, logIndex)) STRICT`);
    for (const [index] of messages.entries()) db.prepare('INSERT INTO events (block, logIndex) VALUES (?,0)').run(index);
    db.exec('BEGIN EXCLUSIVE');
    upgradeRetention(db, 'v2');
    db.exec('COMMIT');
    const pins = new Set();
    const calls = [];
    let now = day;
    t.mock.method(Date, 'now', () => now);
    const replica = {
        async copy({ block }, reserve) {
            calls.push(`copy ${block}`);
            const cid = messages[block];
            if (this.pause) return { status: 'retry', reason: this.pause };
            if (this.conflictAt === block) return { status: 'conflict', cid };
            if (!cid) return { status: 'retry', reason: 'deadline' };
            if (cid === 'denied') return { status: 'rejected', reason: 'unregistered' };
            if (!reserve(cid, cid.length)) return { status: 'capacity', cid };
            calls.push(`pin ${cid}`);
            pins.add(cid);
            if (this.interrupt) throw new Error('lost reply');
            this.stop?.abort();
            if (this.readback) return { status: 'retry', reason: this.readback };
            return { status: 'pinned', cid };
        },
        async audit(cid) {
            calls.push(`audit ${cid}`);
            return this.observed ?? (pins.has(cid) ? 'pinned' : 'pin_missing');
        },
    };
    function reopen(limit = 20) {
        db.close();
        db = new DatabaseSync(path);
        return retention(db, replica, limit);
    }
    return { calls, pins, replica, reopen, advance(ms) { now += ms; }, run: sql => db.exec(sql) };
}

test('the replica checks each publication but counts the same message only once toward its storage limit', async t => {
    const f = fixture(t, ['X', 'X', 'Y', 'denied']);
    const store = f.reopen(1);
    for (const status of ['pinned', 'linked', 'capacity', 'rejected', 'idle']) {
        assert.equal((await store.processOne()).status, status);
    }
    assert.deepEqual(f.calls, ['copy 0', 'pin X', 'copy 1', 'copy 2', 'copy 3']);
    assert.partialDeepStrictEqual(store.retentionStatus(), { reservedBytes: 1, oldest: { block: 2, state: 'capacity' } });
    const resumed = f.reopen(2);
    assert.equal((await resumed.processOne()).status, 'pinned');
    assert.deepEqual(resumed.retentionStatus(), { reservedBytes: 2, oldest: null, oldestMissing: null, lastAudit: null,
        missing: 0, auditsDue: 0, lowSpace: 0, capacityUnknown: 0, spaceRetryDue: null,
        counts: { pinned: 2, linked: 1, rejected: 1 } });
    assert.throws(() => f.reopen(1), /below existing/);
});

test('if the reply from Kubo never arrives, the replica checks its local copy after restart instead of downloading again', async t => {
    const f = fixture(t, ['X']);
    f.replica.interrupt = true;
    await assert.rejects(f.reopen().processOne(), /lost reply/);
    const resumed = f.reopen();
    assert.equal(resumed.retentionStatus().counts.pin_pending, 1);
    assert.equal((await resumed.processOne()).status, 'pinned');
    assert.deepEqual(f.calls, ['copy 0', 'pin X', 'audit X']);
    assert.equal(resumed.retentionStatus().reservedBytes, 1);
});

test('operators can see low or unknown disk space even when an earlier download timed out', async t => {
    const f = fixture(t, [null, 'X', 'Y']);
    const store = f.reopen();
    await store.processOne();
    for (const reason of ['low_space', 'capacity_unknown']) {
        f.advance(1000);
        f.replica.pause = reason;
        await store.processOne();
    }
    const resumed = f.reopen();
    assert.partialDeepStrictEqual(resumed.retentionStatus(), {
        oldest: { reason: 'deadline' }, lowSpace: 1, capacityUnknown: 1, spaceRetryDue: day + 31_000, reservedBytes: 0,
    });
    delete f.replica.pause;
    f.advance(29_000);
    for (let i = 0; i < 2; i++) await resumed.processOne();
    assert.equal(resumed.retentionStatus().spaceRetryDue, day + 32_000);
    f.advance(1000);
    await resumed.processOne();
    assert.partialDeepStrictEqual(resumed.retentionStatus(), { spaceRetryDue: null, lowSpace: 0, capacityUnknown: 0 });
});

test('if shutdown interrupts pin confirmation, the replica checks the local copy as soon as it restarts', async t => {
    const f = fixture(t, ['X']);
    f.replica.stop = new AbortController();
    f.replica.readback = 'pin_uncertain';
    await assert.rejects(f.reopen().processOne(f.replica.stop.signal), { name: 'AbortError' });
    const resumed = f.reopen();
    assert.equal(resumed.retentionStatus().counts.pin_pending, 1);
    assert.equal((await resumed.processOne()).status, 'pinned');
    assert.deepEqual(f.calls, ['copy 0', 'pin X', 'audit X']);
});

test('a missing block stays marked missing after restart until the replica can read it again', async t => {
    const f = fixture(t, ['X']);
    f.replica.readback = 'block_missing';
    assert.equal((await f.reopen().processOne()).status, 'pin_pending');
    const resumed = f.reopen();
    assert.equal(resumed.retentionStatus().missing, 1);
    f.advance(30_000);
    f.replica.observed = 'pin_uncertain';
    assert.equal((await resumed.processOne()).reason, 'pin_uncertain');
    assert.partialDeepStrictEqual(resumed.retentionStatus(), { oldest: { missing: 'block_missing' },
        oldestMissing: { reason: 'pin_uncertain', missing: 'block_missing' } });
    f.advance(60_000);
    delete f.replica.observed;
    assert.equal((await resumed.processOne()).status, 'pinned');
    assert.equal(resumed.retentionStatus().missing, 0);
    assert.deepEqual(f.calls, ['copy 0', 'pin X', 'audit X', 'audit X']);
});

test('the daily check restores lost pins, retries uncertain reads and stops on conflicting data', async t => {
    const f = fixture(t, ['X']);
    const store = f.reopen(1);
    await store.processOne();
    f.pins.clear();
    f.advance(day - 1);
    assert.equal((await store.processOne()).status, 'idle');
    assert.equal(store.retentionStatus().auditsDue, 0);
    f.advance(1);
    assert.equal(store.retentionStatus().auditsDue, 1);
    assert.equal((await store.processOne()).status, 'pinned');
    assert.equal(store.retentionStatus().auditsDue, 0);
    assert.deepEqual(f.calls.slice(-3), ['audit X', 'copy 0', 'pin X']);
    assert.equal(store.retentionStatus().reservedBytes, 1);
    f.advance(day);
    f.replica.observed = 'pin_uncertain';
    assert.equal((await store.processOne()).status, 'pin_pending');
    f.advance(30_000);
    f.replica.observed = 'conflict';
    assert.equal((await f.reopen().processOne()).status, 'conflict');
    f.advance(day);
    const resumed = f.reopen();
    assert.equal((await resumed.processOne()).status, 'idle');
    assert.equal(resumed.retentionStatus().reservedBytes, 1);
    assert.deepEqual(f.calls.slice(-2), ['audit X', 'audit X']);

    f.run('INSERT INTO events (block, logIndex) VALUES (0, 1)');
    assert.equal((await resumed.processOne()).status, 'conflict');
    assert.deepEqual(f.calls.slice(-2), ['audit X', 'copy 0']);
    assert.partialDeepStrictEqual(resumed.retentionStatus(), { reservedBytes: 1, counts: { conflict: 2 } });
});

test('a second log with conflicting bytes stops audits of the shared copy but keeps its reservation', async t => {
    const f = fixture(t, ['X', 'X', 'Y']);
    f.replica.conflictAt = 1;
    const store = f.reopen(2);
    assert.equal((await store.processOne()).status, 'pinned');
    assert.equal((await store.processOne()).status, 'conflict');
    assert.deepEqual(store.retentionStatus().counts, { conflict: 2, pending: 1 });
    assert.equal(store.retentionStatus().reservedBytes, 1);
    assert.equal((await store.processOne()).status, 'pinned');

    f.advance(day);
    const resumed = f.reopen(2);
    assert.equal(resumed.retentionStatus().auditsDue, 1);
    assert.equal((await resumed.processOne()).block, 2);
    assert.equal((await resumed.processOne()).status, 'idle');
    assert.deepEqual(f.calls, ['copy 0', 'pin X', 'copy 1', 'copy 2', 'pin Y', 'audit Y']);
});

test('linked logs follow their shared copy into conflict, including on older journals', async t => {
    const f = fixture(t, ['X', 'X', 'X']);
    f.replica.conflictAt = 2;
    const store = f.reopen(1);
    for (const status of ['pinned', 'linked', 'conflict']) {
        assert.equal((await store.processOne()).status, status);
    }
    assert.deepEqual(store.retentionStatus().counts, { conflict: 3 });

    f.run("UPDATE events SET state = 'linked' WHERE block = 1");
    const resumed = f.reopen(1);
    assert.deepEqual(resumed.retentionStatus().counts, { conflict: 3 });
    assert.equal(resumed.retentionStatus().reservedBytes, 1);
});

test('reopening an older journal stops repair of a copy already in conflict on another log', async t => {
    const f = fixture(t, ['X', 'X']);
    f.replica.readback = 'block_missing';
    assert.equal((await f.reopen(1).processOne()).status, 'pin_pending');
    f.run("UPDATE events SET state = 'conflict', cid = 'X' WHERE block = 1");
    f.advance(day);
    const resumed = f.reopen(1);
    assert.deepEqual(resumed.retentionStatus().counts, { conflict: 2 });
    assert.equal(resumed.retentionStatus().reservedBytes, 1);
    assert.equal(resumed.retentionStatus().missing, 0);
    assert.equal((await resumed.processOne()).status, 'idle');
    assert.deepEqual(f.calls, ['copy 0', 'pin X']);
});

test('a conflict ends earlier waits for space without charging or downloading again', async t => {
    const f = fixture(t, ['XY', 'XY']);
    f.replica.conflictAt = 1;
    const store = f.reopen(1);
    assert.equal((await store.processOne()).status, 'capacity');
    assert.equal((await store.processOne()).status, 'conflict');
    assert.deepEqual(store.retentionStatus().counts, { conflict: 2 });
    const resumed = f.reopen(2);
    assert.equal((await resumed.processOne()).status, 'idle');
    assert.equal(resumed.retentionStatus().reservedBytes, 0);
    assert.deepEqual(f.calls, ['copy 0', 'copy 1']);
});

test('a changed CID on retry cannot quarantine a different message', async t => {
    const messages = ['X', 'YZ'];
    const f = fixture(t, messages);
    const store = f.reopen(1);
    assert.equal((await store.processOne()).status, 'pinned');
    assert.equal((await store.processOne()).status, 'capacity');
    messages[1] = 'X';
    f.replica.conflictAt = 1;
    const resumed = f.reopen(3);
    await assert.rejects(resumed.processOne(), /position changed CID/);
    assert.deepEqual(resumed.retentionStatus().counts, { pinned: 1, capacity: 1 });
});

test('the replica stops reporting a lost copy as verified before trying to download a replacement', async t => {
    const f = fixture(t, ['X']);
    const store = f.reopen(1);
    await store.processOne();
    f.pins.clear();
    f.advance(day);
    f.replica.interrupt = true;
    await assert.rejects(store.processOne(), /lost reply/);
    const resumed = f.reopen(1);
    assert.deepEqual(resumed.retentionStatus().counts, { pin_pending: 1 });
    assert.equal(resumed.retentionStatus().oldest.reason, 'pin_missing');
    assert.equal((await resumed.processOne()).status, 'pinned');
    assert.equal(f.calls.at(-1), 'audit X');
    assert.equal(resumed.retentionStatus().reservedBytes, 1);
});

test('one unavailable message does not stop the replica from saving later messages', async t => {
    const messages = [null, 'Y', 'Z', 'W'];
    const f = fixture(t, messages);
    const store = f.reopen();
    assert.equal((await store.processOne()).status, 'retry');
    assert.equal((await store.processOne()).block, 1);
    messages[0] = 'X';
    f.advance(day);
    for (const block of [0, 1, 2, 3]) assert.equal((await f.reopen().processOne()).block, block);
    assert.deepEqual(f.calls.slice(0, 6), ['copy 0', 'copy 1', 'pin Y', 'copy 0', 'pin X', 'audit Y']);
});

test('restarting the replica preserves the wait between download attempts, up to one hour', async t => {
    const f = fixture(t, [null]);
    for (const seconds of [30, 60, 120, 240, 480, 960, 1920, 3600, 3600]) {
        assert.equal((await f.reopen().processOne()).status, 'retry');
        f.advance(seconds * 1000 - 1);
        assert.equal((await f.reopen().processOne()).status, 'idle');
        f.advance(1);
    }
});

test('the replica must record its storage reservation before pinning and handles only one message at a time', async t => {
    const f = fixture(t, ['X', 'Y']);
    const store = f.reopen();
    f.run(`CREATE TRIGGER refuse BEFORE UPDATE OF charged ON events BEGIN SELECT RAISE(ABORT, 'stop'); END`);
    await assert.rejects(store.processOne(), /stop/);
    assert.partialDeepStrictEqual(store.retentionStatus(), { counts: { pending: 2 }, reservedBytes: 0 });
    f.run('DROP TRIGGER refuse');
    await assert.rejects(store.processOne(AbortSignal.abort()), { name: 'AbortError' });
    const first = store.processOne();
    await assert.rejects(store.processOne(), /already running/);
    await first;
    assert.deepEqual(f.calls, ['copy 0', 'copy 0', 'pin X']);
});

test('with more space the replica saves duplicate messages once and leaves oversized messages waiting', async t => {
    const f = fixture(t, ['ABC', 'AB', 'AB']);
    f.run('UPDATE events SET block = 1, logIndex = 1 WHERE block = 2');
    const small = f.reopen(1);
    for (let index = 0; index < 3; index++) assert.equal((await small.processOne()).status, 'capacity');
    const larger = f.reopen(2);
    t.mock.method(f.replica, 'copy', () => { throw new Error('interrupted'); }, { times: 1 });
    await assert.rejects(larger.processOne(), /interrupted/);
    for (const state of ['pinned', 'linked', 'idle']) assert.equal((await larger.processOne()).status, state);
    assert.partialDeepStrictEqual(larger.retentionStatus(), { reservedBytes: 2, oldest: { block: 0 } });
    assert.equal((await f.reopen(5).processOne()).block, 0);
    assert.deepEqual([...f.pins], ['AB', 'ABC']);
});

test('operators can identify a lost pin separately from messages waiting for space or an inconclusive check', async t => {
    const messages = ['large', 'X', 'Y'];
    const f = fixture(t, messages);
    const store = f.reopen(2);
    for (const state of ['capacity', 'pinned', 'pinned']) assert.equal((await store.processOne()).status, state);
    f.advance(day);
    f.pins.delete('X');
    messages[1] = null;
    assert.equal(store.retentionStatus().auditsDue, 2);
    assert.equal((await store.processOne()).reason, 'deadline');
    assert.equal(store.retentionStatus().auditsDue, 1);
    f.replica.observed = 'pin_uncertain';
    await store.processOne();
    const resumed = f.reopen(2);
    assert.partialDeepStrictEqual(resumed.retentionStatus(), {
        counts: { capacity: 1, pin_pending: 2 }, missing: 1, lastAudit: day * 2, auditsDue: 0,
        oldest: { block: 0, state: 'capacity', missing: null },
        oldestMissing: { block: 1, logIndex: 0, reason: 'deadline', missing: 'pin_missing' },
    });
    f.advance(30_000);
    messages[1] = 'X';
    delete f.replica.observed;
    assert.equal((await resumed.processOne()).status, 'pinned');
    assert.partialDeepStrictEqual(resumed.retentionStatus(), { oldestMissing: null, missing: 0,
        counts: { pin_pending: 1 } });
});

test('raising the storage limit lets new copies start without making repairs wait for the whole queue', async t => {
    const messages = ['X', ...Array.from({ length: 33 }, (_, i) => `message-${i}`)];
    const f = fixture(t, messages);
    const store = f.reopen(1);
    await store.processOne();
    for (let i = 1; i < messages.length; i++) assert.equal((await store.processOne()).status, 'capacity');
    f.pins.clear();
    messages[0] = null;
    f.advance(day);
    assert.equal((await store.processOne()).status, 'pin_pending');
    messages[0] = 'X';
    f.advance(30_000);
    const pick = async () => (await f.reopen(500).processOne()).block;
    assert.deepEqual(new Set([await pick(), await pick()]), new Set([0, 1]));
    assert.equal(f.pins.has('X'), true);
});
