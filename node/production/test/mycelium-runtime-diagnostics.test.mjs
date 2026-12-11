import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { MyceliumRuntimeError, observeMycelium, runtimeReason } from '../src/mycelium/runtime-error.mjs';

function directory(t) {
    const dir = mkdtempSync(join(tmpdir(), 'mycelium-diag-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    return dir;
}

test('only known typed reasons reach interrupted health and logs; shutdown has none', async () => {
    const known = new MyceliumRuntimeError('saved_job_mismatch', 'private contents');
    const tampered = new MyceliumRuntimeError('checkpoint_damaged');
    tampered.code = 'private contents';
    assert.throws(() => new MyceliumRuntimeError('private contents'), TypeError);
    for (const [error, stopped, reason] of [[known, false, known.code], [known, true], [tampered, false],
        [Object.assign(Error('private contents'), { code: known.code }), false], [null, false]]) {
        const controller = new AbortController(), state = { status: 'idle' }, logs = [];
        await observeMycelium(() => { if (stopped) controller.abort(); throw error; }, controller.signal, state, r => logs.push(r));
        const status = stopped ? 'stopped' : 'interrupted';
        assert.deepEqual(state, { status: 'idle', mycelium: status, ...(reason && { myceliumReason: reason }) });
        assert.deepEqual(logs, [{ event: 'mycelium_started' }, { event: 'mycelium_' + status, ...(reason && { reason }) }]);
    }
});

test('malformed JSON, missing payload and wrong checksum have the same bounded diagnostic', async t => {
    const { openDayJournal } = await import('../src/mycelium/journal.mjs');
    const dir = directory(t);
    openDayJournal(dir, {}).close();
    for (const invalid of ['private contents', 'null', '{}', '{"data":{},"checksum":"private contents"}']) {
        const db = new DatabaseSync(join(dir, 'days.sqlite'));
        try { db.prepare('UPDATE owner SET identity=?').run(invalid); } finally { db.close(); }
        assert.throws(() => openDayJournal(dir, {}), e => runtimeReason(e) === 'checkpoint_damaged');
    }
});

test('frozen report conflict is labelled; filesystem and SQLite errors are not', async t => {
    const { openDayJournal } = await import('../src/mycelium/journal.mjs');
    const dir = directory(t), journal = openDayJournal(dir, {});
    try {
        writeFileSync(join(dir, 'reports', '2026-01-01.json'), 'private contents');
        assert.throws(() => journal.export('2026-01-01', '{}'), e => runtimeReason(e) === 'frozen_report_mismatch');
        assert.throws(() => openDayJournal(dir, {}), e => e.code === 'ERR_SQLITE_ERROR' && !runtimeReason(e));
        assert.throws(() => openDayJournal(join(dir, 'absent'), {}), e => e.code === 'ENOENT' && !runtimeReason(e));
    } finally { journal.close(); }
});
