import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { Wallet, keccak256 } from 'ethers';
import { encodeLedgerCall } from '@oyaprotocol/ethereum';
import { digest } from '../src/inbox/protocol.mjs';
import { openDayJournal } from '../src/mycelium/journal.mjs';
import { receiptBlockCid } from '../src/retrieval-attestation.mjs';

const day = '2030-01-12', next = '2030-01-13', ledgerContract = '0x' + '11'.repeat(20);
const limits = { gasLimit: 40000n, feePerGas: 5n };
const encode = (key, data) => JSON.stringify({ data, checksum: digest([key, data]) });

// Start from the frozen-day schema, not a database already initialized by the candidate.
function legacy(t) {
    const directory = mkdtempSync(join(tmpdir(), 'signed-day-'));
    t.after(() => rmSync(directory, { force: true, recursive: true }));
    for (const dir of ['jobs', 'reports']) mkdirSync(join(directory, dir), { mode: 0o700 });
    const wallet = Wallet.createRandom(), owner = { sender: wallet.address.toLowerCase(), chainId: 31337, ledgerContract };
    const plan = { version: 1, day, ...owner, roster: [{ nodeAddress: owner.sender, target: 'self' }] };
    const bytes = JSON.stringify({ version: 1, day, ...owner, validated: [], unconfirmed: [] }, null, 2) + '\n';
    const cid = receiptBlockCid(Buffer.from(bytes));
    const path = join(directory, 'days.sqlite');
    function sql(fn) { const db = new DatabaseSync(path); try { return fn(db); } finally { db.close(); } }
    sql(db => {
        db.exec(`CREATE TABLE owner(identity TEXT NOT NULL);
            CREATE TABLE days(day TEXT PRIMARY KEY, plan TEXT NOT NULL, frozen TEXT, exported INTEGER NOT NULL DEFAULT 0);
            CREATE TABLE slots(day TEXT NOT NULL, node TEXT NOT NULL, state TEXT NOT NULL, PRIMARY KEY(day,node))`);
        db.prepare('INSERT INTO owner VALUES (?)').run(encode('owner', owner));
        db.prepare('INSERT INTO days VALUES (?,?,?,1)').run(day, encode(day, plan), encode(day, bytes));
    });
    chmodSync(path, 0o600);
    const open = (identity = owner) => openDayJournal(directory, identity, { existingOnly: true });
    async function tx(changes = {}, signer = wallet) {
        const rawTransaction = await signer.signTransaction({ type: 2, chainId: owner.chainId, to: ledgerContract,
            data: encodeLedgerCall(cid), nonce: 0, gasLimit: limits.gasLimit, maxFeePerGas: limits.feePerGas,
            maxPriorityFeePerGas: 1n, ...changes });
        return { rawTransaction, transactionHash: keccak256(rawTransaction) };
    }
    return { directory, open, sql, tx, owner, plan, bytes, cid };
}

test('never infer a missing or ambiguous report queue from the current worker', t => {
    const { open, sql, owner, plan } = legacy(t);
    const execution = { mode: 'ledger', chainId: owner.chainId, ledgerContract, nodeAddress: owner.sender };
    for (const changed of [{ ...plan, roster: [{ nodeAddress: owner.sender }] }, { ...plan, localQueue: 'other' }]) {
        sql(db => db.prepare('UPDATE days SET plan=? WHERE day=?').run(encode(day, changed), day));
        const journal = open();
        try {
            for (const queue of ['self', 'other', owner.sender]) {
                assert.throws(() => journal.freshReport(day, execution, queue), { code: 'checkpoint_damaged' });
            }
        } finally { journal.close(); }
    }
});

test('inspection refuses the legacy journal without adding a witness column', t => {
    const { directory, owner, sql } = legacy(t);
    for (const reportAccess of ['inspect', 'publish']) assert.throws(() => openDayJournal(directory, owner, { reportAccess }), /schema/);
    assert.throws(() => openDayJournal(directory, owner, { existingOnly: true, allowUpgrade: false }), /Unknown Mycelium journal option/);
    assert.equal(sql(db => db.prepare('PRAGMA user_version').get().user_version), 0);
    assert.ok(!sql(db => db.prepare('PRAGMA table_info(days)').all()).some(row => row.name === 'report_attempt'));
});

test('upgrade the original frozen row in place; retain the latest signed day across unsigned days and restarts', async t => {
    const { open, sql, tx, owner, plan, bytes, cid } = legacy(t);
    assert.throws(() => open({ ...owner, chainId: 1 }), /identity changed/);
    assert.equal(sql(db => db.prepare('PRAGMA user_version').get().user_version), 0);
    let journal = open();
    const original = await tx(), witness = { day, frozen: bytes, transactionHash: original.transactionHash };
    try {
        assert.throws(open, /locked/);
        assert.equal(journal.reportAttempt(), null);
        const execution = { mode: 'ledger', chainId: owner.chainId, ledgerContract, nodeAddress: owner.sender };
        assert.deepEqual(journal.freshReport(day, execution, 'self'), { cid, frozen: bytes, local: null });
        assert.throws(() => journal.freshReport(day, execution, 'another-target'), /target/);
        assert.throws(() => journal.freshReport(day, { ...execution, chainId: 1 }, 'self'), /signer or Ledger/);
        for (const invalid of [await tx({ data: encodeLedgerCall(receiptBlockCid(Buffer.from(bytes.trimEnd()))) }),
            await tx({ to: owner.sender }), await tx({ chainId: 1 }), await tx({}, Wallet.createRandom()),
            await tx({ gasLimit: limits.gasLimit + 1n }), await tx({ maxFeePerGas: limits.feePerGas + 1n }),
            { ...original, transactionHash: '0x' + '00'.repeat(32) }]) {
            assert.throws(() => journal.recordReportAttempt(day, invalid, limits), /invalid_transaction_checkpoint/);
        }
        assert.throws(() => journal.recordReportAttempt(day, original), /limits/);
        assert.equal(journal.reportAttempt(), null);
        journal.recordReportAttempt(day, original, limits);
        journal.recordReportAttempt(day, original, limits);
        const replacement = await tx({ nonce: 1 });
        assert.throws(() => journal.recordReportAttempt(day, replacement, limits), /replace/);
        assert.deepEqual(journal.reportAttempt('self'), witness);
        assert.throws(() => journal.reportAttempt('another-target'), { code: 'identity_mismatch' });
        journal.create({ ...plan, day: next });
        assert.throws(() => journal.recordReportAttempt(next, original, limits), /No frozen/);
        journal.freeze(next, bytes.replace(day, next));
    } finally { journal.close(); }
    journal = open();
    try {
        assert.deepEqual(journal.reportAttempt(), witness);
        const newer = await tx({ nonce: 1, data: encodeLedgerCall(receiptBlockCid(Buffer.from(journal.frozen(next)))) });
        journal.recordReportAttempt(next, newer, limits);
        assert.equal(journal.reportAttempt().day, next);
        assert.throws(() => journal.recordReportAttempt(day, original, limits), /replace/);
    } finally { journal.close(); }
    const rows = sql(db => db.prepare('SELECT day,exported,report_attempt FROM days ORDER BY day').all());
    assert.equal(rows[0].exported, 1);
    assert.deepEqual(JSON.parse(rows[0].report_attempt).data, { cid, transactionHash: original.transactionHash });
});

test('an open transaction cannot acknowledge a signer checkpoint', async t => {
    const { open, tx, plan } = legacy(t), journal = open(), original = await tx();
    try {
        assert.throws(() => journal.create({ ...plan, day: next, roster: [...plan.roster, ...plan.roster] }), /UNIQUE/);
        assert.throws(() => journal.recordReportAttempt(day, original, limits), /own commit/);
        assert.throws(() => journal.reportAttempt(), /own commit/);
    } finally { journal.close(); }
    const reopened = open();
    try { assert.equal(reopened.reportAttempt(), null); } finally { reopened.close(); }
});

test('truncated witness, changed frozen bytes or partial/unknown schema never become a fresh attempt', async t => {
    const { open, sql, tx, bytes } = legacy(t), journal = open();
    try { journal.recordReportAttempt(day, await tx(), limits); } finally { journal.close(); }
    const { report_attempt } = sql(db => db.prepare('SELECT report_attempt FROM days').get());
    for (const [column, value] of [['report_attempt', report_attempt.slice(0, -1)], ['frozen', encode(day, bytes.trimEnd())],
        ['frozen', encode(day, bytes.replace(day, next))]]) {
        sql(db => db.prepare(`UPDATE days SET ${column}=?`).run(value));
        const reopened = open();
        try { assert.throws(() => reopened.reportAttempt(), { code: 'checkpoint_damaged' }); }
        finally { reopened.close(); }
        sql(db => db.prepare('UPDATE days SET report_attempt=?, frozen=?').run(report_attempt, encode(day, bytes)));
    }
    sql(db => db.exec('PRAGMA user_version=2'));
    assert.throws(open, /schema/);
    sql(db => db.exec('PRAGMA user_version=1; ALTER TABLE days DROP COLUMN report_attempt'));
    assert.throws(open, /schema/);
    sql(db => db.exec('PRAGMA user_version=0; DROP TABLE slots'));
    assert.throws(open, /schema/);
});
