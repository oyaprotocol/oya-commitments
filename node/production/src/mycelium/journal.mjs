// The database owns the day clock, receiver slots and frozen bytes. The job directories
// are independent one-way claims: even an older observation row cannot authorize a second send.
import { MyceliumRuntimeError, runtimeReason } from './runtime-error.mjs';
import { DatabaseSync } from 'node:sqlite';
import { closeSync, constants, fstatSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync,
    readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { digest } from '../inbox/protocol.mjs';
import { publicAddress } from '../public-settings.mjs';
import { SEPOLIA_DEFAULTS } from '../defaults.mjs';

function syncDir(path) {
    const fd = openSync(path, 'r');
    try { fsyncSync(fd); } finally { closeSync(fd); }
}
function privatePath(path, directory) {
    const st = lstatSync(path);
    if (!(directory ? st.isDirectory() : st.isFile() && st.nlink === 1) || st.uid !== process.getuid() || (st.mode & 0o077)) {
        throw new MyceliumRuntimeError('journal_permissions', 'Expected a private, owned Mycelium journal.');
    }
}
function makeDir(path) {
    try { mkdirSync(path, { mode: 0o700 }); }
    catch (e) { if (e.code !== 'EEXIST') throw e; }
    privatePath(path, true);
}
const encode = (key, data) => JSON.stringify({ data, checksum: digest([key, data]) });
function decode(key, text) {
    let record;
    try { record = JSON.parse(text); } catch { /* malformed checkpoint */ }
    if (!record || !Object.hasOwn(record, 'data') || digest([key, record.data]) !== record.checksum) {
        throw new MyceliumRuntimeError('checkpoint_damaged', 'Damaged Mycelium checkpoint.');
    }
    return record.data;
}

export function openDayJournal(directory, identity, { existingOnly = false } = {}) {
    directory = resolve(directory);
    privatePath(directory, true);
    const path = join(directory, 'days.sqlite'), jobs = join(directory, 'jobs'), reports = join(directory, 'reports');
    try { privatePath(path, false); }
    catch (e) {
        if (existingOnly || e.code !== 'ENOENT') throw e;
        if (readdirSync(directory).length) throw new MyceliumRuntimeError('journal_conflict', 'Missing Mycelium journal in a nonempty directory.');
        closeSync(openSync(path, 'wx', 0o600));
    }
    const db = new DatabaseSync(path);
    const stmt = sql => db.prepare(sql);
    try {
        // This connection keeps the OS lock across commits. Process death releases it without stealing a lease.
        db.exec('PRAGMA locking_mode=EXCLUSIVE; PRAGMA synchronous=EXTRA; PRAGMA fullfsync=ON; BEGIN EXCLUSIVE');
        if (!stmt("SELECT 1 FROM sqlite_master WHERE name='owner'").get()) {
            if (existingOnly) throw new MyceliumRuntimeError('checkpoint_damaged', 'Missing Mycelium journal owner.');
            if (readdirSync(directory).some(n => !['days.sqlite', 'days.sqlite-journal'].includes(n))) {
                throw new MyceliumRuntimeError('journal_conflict', 'Refusing to initialize over an existing Mycelium journal.');
            }
            db.exec(`CREATE TABLE owner(identity TEXT NOT NULL);
                CREATE TABLE days(day TEXT PRIMARY KEY, plan TEXT NOT NULL, frozen TEXT, exported INTEGER NOT NULL DEFAULT 0);
                CREATE TABLE slots(day TEXT NOT NULL, node TEXT NOT NULL, state TEXT NOT NULL, PRIMARY KEY(day,node));`);
            stmt('INSERT INTO owner VALUES (?)').run(encode('owner', identity));
        }
        const owner = decode('owner', stmt('SELECT identity FROM owner').get()?.identity);
        if (digest(owner) !== digest(identity)) throw new MyceliumRuntimeError('identity_mismatch', 'Mycelium journal identity changed.');
        db.exec('COMMIT');
        if (existingOnly || stmt('SELECT 1 FROM days LIMIT 1').get()) {
            privatePath(jobs, true); privatePath(reports, true);
        } else {
            makeDir(jobs); makeDir(reports); syncDir(directory);
        }
        return {
            close: () => db.close(),
            select(today) {
                const row = stmt('SELECT * FROM days WHERE exported=0 OR day=? ORDER BY day LIMIT 1').get(today);
                if (!row) return null;
                return { plan: decode(row.day, row.plan), frozen: row.frozen === null ? null : decode(row.day, row.frozen) };
            },
            create(plan) {
                const { day } = plan;
                if (stmt('SELECT day FROM days WHERE day>=?').get(day) ||
                    readdirSync(jobs).some(n => n.startsWith(`${day}-`)) || lstatSync(join(reports, `${day}.json`), { throwIfNoEntry: false })) {
                    throw new MyceliumRuntimeError('journal_conflict', 'Refusing to recreate a Mycelium day.');
                }
                db.exec('BEGIN');
                stmt('INSERT INTO days(day,plan) VALUES (?,?)').run(day, encode(day, plan));
                const insert = stmt('INSERT INTO slots VALUES (?,?,?)');
                for (const { nodeAddress: node } of plan.roster) {
                    insert.run(day, node, encode([day, node], { phase: 'ready', last: 'not_attempted', nextPollAt: plan.start }));
                }
                db.exec('COMMIT');
            },
            slots(day) {
                return new Map(stmt('SELECT node,state FROM slots WHERE day=?').all(day)
                    .map(({ node, state }) => [node, decode([day, node], state)]));
            },
            update(day, node, state) {
                if (stmt('UPDATE slots SET state=? WHERE day=? AND node=?').run(encode([day, node], state), day, node).changes !== 1) {
                    throw new MyceliumRuntimeError('checkpoint_damaged', 'Missing Mycelium receiver slot.');
                }
            },
            claim(day, node) {
                const slot = join(jobs, `${day}-${node}`);
                try { mkdirSync(slot, { mode: 0o700 }); }
                catch (e) { if (e.code === 'EEXIST') return false; throw e; }
                syncDir(jobs);
                return true;
            },
            file(day, node) { return join(jobs, `${day}-${node}`, 'job.json'); },
            frozen(day) {
                const row = stmt('SELECT frozen FROM days WHERE day=?').get(day);
                if (!row?.frozen) throw new Error('No frozen Mycelium report for this day.');
                return decode(day, row.frozen);
            },
            freeze(day, bytes) {
                if (stmt('UPDATE days SET frozen=? WHERE day=? AND frozen IS NULL').run(encode(day, bytes), day).changes !== 1) {
                    throw new MyceliumRuntimeError('journal_conflict', 'Mycelium report already frozen.');
                }
            },
            export(day, bytes) {
                const file = join(reports, `${day}.json`);
                if (!lstatSync(file, { throwIfNoEntry: false })) {
                    const tmp = join(reports, `.${randomUUID()}.tmp`), fd = openSync(tmp, 'wx', 0o600);
                    try { writeFileSync(fd, bytes); fsyncSync(fd); } finally { closeSync(fd); }
                    linkSync(tmp, file); unlinkSync(tmp);
                }
                const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
                try {
                    const st = fstatSync(fd);
                    if (!st.isFile() || st.size !== Buffer.byteLength(bytes) || !readFileSync(fd).equals(Buffer.from(bytes))) {
                        throw new MyceliumRuntimeError('frozen_report_mismatch', 'Frozen report differs.');
                    }
                } finally { closeSync(fd); }
                syncDir(reports);
                stmt('UPDATE days SET exported=1 WHERE day=? AND exported=0').run(day);
            },
        };
    } catch (error) { db.close(); throw error; }
}

/** Recover an already-frozen day, regardless of the current registry designation. */
export function restoreFrozenReport(directory, day, identity) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10) !== day) {
        throw new Error('Invalid Mycelium day.');
    }
    const journal = openDayJournal(directory, identity, { existingOnly: true });
    try { journal.export(day, journal.frozen(day)); } finally { journal.close(); }
}

if (import.meta.main) {
    try {
        const [command, directory, day, address, ...extra] = process.argv.slice(2);
        if (command !== 'restore' || !address || extra.length) throw new Error();
        restoreFrozenReport(directory, day, { sender: publicAddress(address), chainId: SEPOLIA_DEFAULTS.chainId,
            ledgerContract: SEPOLIA_DEFAULTS.ledgerContract.toLowerCase() });
        console.log(`reports/${day}.json`);
    } catch (error) {
        const reason = runtimeReason(error);
        console.error('Cannot restore frozen report. Stop the worker and check the existing journal, UTC day and public sender address.' +
            (reason ? ` Reason: ${reason}.` : ''));
        process.exitCode = 1;
    }
}
