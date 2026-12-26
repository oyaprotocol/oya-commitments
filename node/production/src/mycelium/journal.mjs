// The database owns the day clock, receiver slots and frozen bytes. The job directories
// are independent one-way claims: even an older observation row cannot authorize a second send.
import { isMain } from '../is-main.mjs';
import { MyceliumRuntimeError, runtimeReason } from './runtime-error.mjs';
import { DatabaseSync } from 'node:sqlite';
import { closeSync, constants, fstatSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync,
    readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { digest, validateTransaction } from '../inbox/protocol.mjs';
import { EVIDENCE_BODY_LIMIT } from '../ledger-evidence.mjs';
import { receiptBlockCid } from '../retrieval-attestation.mjs';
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

export function openDayJournal(directory, identity, { existingOnly = false, reportAccess, ...unknown } = {}) {
    if (Object.keys(unknown).length) throw new TypeError('Unknown Mycelium journal option.');
    if (reportAccess !== undefined) {
        if (!['inspect', 'publish'].includes(reportAccess)) throw new TypeError('Unknown Mycelium report access.');
        existingOnly = true;
    }
    directory = resolve(directory);
    privatePath(directory, true);
    const path = join(directory, 'days.sqlite'), jobs = join(directory, 'jobs'), reports = join(directory, 'reports');
    let created = false;
    try { privatePath(path, false); }
    catch (e) {
        if (existingOnly || e.code !== 'ENOENT') throw e;
        if (readdirSync(directory).length) throw new MyceliumRuntimeError('journal_conflict', 'Missing Mycelium journal in a nonempty directory.');
        closeSync(openSync(path, 'wx', 0o600));
        created = true;
    }
    const db = new DatabaseSync(path, { readOnly: reportAccess === 'inspect' });
    const stmt = sql => db.prepare(sql);
    try {
        // Keep writers out until close. Read-only inspectors can coexist with other readers.
        db.exec('PRAGMA locking_mode=EXCLUSIVE; PRAGMA synchronous=EXTRA; PRAGMA fullfsync=ON; BEGIN EXCLUSIVE');
        if (!stmt("SELECT 1 FROM sqlite_master WHERE name='owner'").get()) {
            if (!created) throw new MyceliumRuntimeError('checkpoint_damaged', 'Missing Mycelium journal owner.');
            if (readdirSync(directory).some(n => !['days.sqlite', 'days.sqlite-journal'].includes(n))) {
                throw new MyceliumRuntimeError('journal_conflict', 'Refusing to initialize over an existing Mycelium journal.');
            }
            db.exec(`CREATE TABLE owner(identity TEXT NOT NULL);
                CREATE TABLE days(day TEXT PRIMARY KEY, plan TEXT NOT NULL, frozen TEXT, exported INTEGER NOT NULL DEFAULT 0);
                CREATE TABLE slots(day TEXT NOT NULL, node TEXT NOT NULL, state TEXT NOT NULL, PRIMARY KEY(day,node));`);
            stmt('INSERT INTO owner VALUES (?)').run(encode('owner', identity));
        }
        const owners = stmt('SELECT identity FROM owner LIMIT 2').all();
        if (owners.length !== 1) throw new MyceliumRuntimeError('checkpoint_damaged', 'Invalid Mycelium journal owner.');
        const owner = decode('owner', owners[0].identity);
        if (digest(owner) !== digest(identity)) throw new MyceliumRuntimeError('identity_mismatch', 'Mycelium journal identity changed.');
        // The original day schema has user_version 0. Never repair a missing witness column on a newer database.
        const version = stmt('PRAGMA user_version').get().user_version;
        const columns = table => stmt(`PRAGMA table_info(${table})`).all().map(c => [c.name, c.type,
            c.notnull && 'NOT NULL', c.pk && `PK${c.pk}`, c.dflt_value !== null && `DEFAULT ${c.dflt_value}`]
            .filter(Boolean).join(' ')).join(', ');
        const legacy = 'day TEXT PK1, plan TEXT NOT NULL, frozen TEXT, exported INTEGER NOT NULL DEFAULT 0';
        const days = columns('days');
        if (columns('owner') !== 'identity TEXT NOT NULL' || columns('slots') !== 'day TEXT NOT NULL PK1, node TEXT NOT NULL PK2, state TEXT NOT NULL' ||
            !((reportAccess === undefined && version === 0 && days === legacy) || (version === 1 && days === legacy + ', report_attempt TEXT'))) {
            throw new MyceliumRuntimeError('checkpoint_damaged', 'Unknown Mycelium journal schema.');
        }
        if (version === 0) db.exec('ALTER TABLE days ADD COLUMN report_attempt TEXT; PRAGMA user_version=1');
        db.exec('COMMIT');
        if (existingOnly || stmt('SELECT 1 FROM days LIMIT 1').get()) {
            privatePath(jobs, true); privatePath(reports, true);
        } else {
            makeDir(jobs); makeDir(reports); syncDir(directory);
        }
        const execution = { mode: 'ledger', nodeAddress: owner.sender, chainId: owner.chainId, ledgerContract: owner.ledgerContract };
        function frozen(day) {
            checkDay(day);
            const row = stmt('SELECT frozen FROM days WHERE day=?').get(day);
            if (row?.frozen == null) throw new Error('No frozen Mycelium report for this day.');
            const bytes = decode(day, row.frozen);
            if (typeof bytes !== 'string' || !bytes.length) throw new MyceliumRuntimeError('checkpoint_damaged', 'Invalid frozen Mycelium report.');
            return bytes;
        }
        function reportDay(day, target, bytes = frozen(day)) {
            const plan = decode(day, stmt('SELECT plan FROM days WHERE day=?').get(day).plan);
            const self = Array.isArray(plan?.roster) ? plan.roster.filter(r => r?.nodeAddress === owner.sender) : [];
            // A pre-address-routing plan stored the queue on its own roster entry.
            // Never infer a missing binding from today's worker or signer.
            const legacy = self[0]?.target;
            const queue = legacy === undefined ? plan?.localQueue : legacy;
            const matchesDay = value => value?.version === 1 && value.day === day && value.sender === owner.sender &&
                value.chainId === owner.chainId && value.ledgerContract === owner.ledgerContract;
            let report;
            try { report = JSON.parse(bytes); } catch { /* damaged frozen row */ }
            if (!matchesDay(plan) || !matchesDay(report) || !Array.isArray(report.validated) || !Array.isArray(report.unconfirmed) ||
                self.length !== 1 || typeof queue !== 'string' || !queue || (legacy !== undefined && plan.localQueue !== undefined)) {
                throw new MyceliumRuntimeError('checkpoint_damaged', 'Invalid frozen Mycelium day or target.');
            }
            if (target !== undefined && target !== queue) throw new MyceliumRuntimeError('identity_mismatch', 'Mycelium report target changed.');
            return { frozen: bytes, cid: receiptBlockCid(Buffer.from(bytes)), target: queue };
        }
        function reportAttempt(target) {
            if (db.isTransaction) throw new MyceliumRuntimeError('journal_conflict', 'Report checkpoint requires its own commit.');
            const row = stmt('SELECT day,report_attempt FROM days WHERE report_attempt IS NOT NULL ORDER BY day DESC LIMIT 1').get();
            if (!row) return null;
            const report = reportDay(row.day, target), attempt = decode(['report', row.day, report.target], row.report_attempt);
            if (attempt?.cid !== report.cid || typeof attempt.transactionHash !== 'string' ||
                !/^0x[0-9a-f]{64}$/.test(attempt.transactionHash)) {
                throw new MyceliumRuntimeError('checkpoint_damaged', 'Signed Mycelium report differs from the frozen day.');
            }
            return { day: row.day, frozen: report.frozen, transactionHash: attempt.transactionHash };
        }
        const close = () => db.close();
        if (reportAccess === 'inspect') return { reportAttempt, close };
        return {
            close,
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
            frozen,
            reportAttempt,
            freshReport(day, expectedExecution, target) {
                if (typeof target !== 'string' || digest(expectedExecution) !== digest(execution)) {
                    throw new MyceliumRuntimeError('identity_mismatch', 'Mycelium report target, signer or Ledger changed.');
                }
                const bytes = frozen(day);
                if (Buffer.byteLength(bytes) > EVIDENCE_BODY_LIMIT) throw new Error('Frozen Mycelium report exceeds the evidence byte limit.');
                const { cid } = reportDay(day, target, bytes);
                // Reservations advance by day. Skipping an actual journal row would strand it.
                const earlier = stmt('SELECT day FROM days WHERE day < ? AND report_attempt IS NULL ORDER BY day LIMIT 1').get(day);
                if (earlier) {
                    checkDay(earlier.day);
                    throw new Error(`Earlier Mycelium day ${earlier.day} has no recorded signature. Reconcile it first.`);
                }
                return { cid, frozen: bytes, local: reportAttempt(target) };
            },
            recordReportAttempt(day, transaction, limits) {
                const { cid, target } = reportDay(day);
                if (typeof limits?.gasLimit !== 'bigint' || typeof limits?.feePerGas !== 'bigint') throw new Error('Missing report transaction limits.');
                validateTransaction(transaction, cid, execution, limits);
                const last = reportAttempt(), { transactionHash } = transaction;
                if (last?.day === day && last.transactionHash === transactionHash) return;
                if ((last && last.day >= day) || stmt('UPDATE days SET report_attempt=? WHERE day=? AND report_attempt IS NULL')
                    .run(encode(['report', day, target], { cid, transactionHash }), day).changes !== 1) {
                    throw new MyceliumRuntimeError('journal_conflict', 'Refusing to replace a signed Mycelium report.');
                }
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

function checkDay(day) {
    if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(Date.parse(day)) ||
        new Date(day).toISOString().slice(0, 10) !== day) {
        throw new Error('Invalid Mycelium day.');
    }
}

/** Recover an already-frozen day, regardless of the current registry designation. */
export function restoreFrozenReport(directory, day, identity) {
    checkDay(day);
    const journal = openDayJournal(directory, identity, { existingOnly: true });
    try { journal.export(day, journal.frozen(day)); } finally { journal.close(); }
}

if (await isMain(import.meta)) {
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
