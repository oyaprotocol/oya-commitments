import { closeSync, lstatSync, mkdirSync, openSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { SEPOLIA_DEFAULTS } from '../defaults.mjs';
import { ledgerEvidenceSettings } from '../ledger-evidence.mjs';
import { publicAddress } from '../public-settings.mjs';
import { scanPage, ScanPause } from './scan.mjs';
import { createReplica } from './replicate.mjs';
import { retention, upgradeRetention, validateBudget } from './retention.mjs';

class TransactionBlockConflict extends ScanPause {
    constructor(transactionHash, firstBlock, secondBlock) {
        super('transaction_block_conflict');
        this.details = { transactionHash, firstBlock, secondBlock };
    }
}

function privateFile(directory, create) {
    if (![true, false, 'new-directory'].includes(create)) throw new Error('Invalid replica creation mode');
    if (create === 'new-directory') mkdirSync(directory, { mode: 0o700 });
    const dir = lstatSync(directory);
    if (!dir.isDirectory() || dir.uid !== process.getuid() || (dir.mode & 0o777) !== 0o700) {
        throw new Error('Expected an owned mode-0700 replica directory');
    }
    const path = join(directory, 'replica.sqlite');
    const created = create && !readdirSync(directory).length;
    if (created) closeSync(openSync(path, 'wx', 0o600));
    const file = lstatSync(path);
    if (!file.isFile() || file.nlink !== 1 || file.uid !== process.getuid() || (file.mode & 0o777) !== 0o600) {
        throw new Error('Expected a private replica journal');
    }
    return { path, created };
}

export function openReplicationStore(directory, settings, { create = true } = {}) {
    const { evidence, startBlock, maxEvents, localPeerId, publishers, maxPinnedBytes } = settings;
    const config = ledgerEvidenceSettings(evidence);
    const { chainId, ledgerContract } = config;
    if (chainId !== SEPOLIA_DEFAULTS.chainId || ledgerContract !== publicAddress(SEPOLIA_DEFAULTS.ledgerContract) ||
        !Number.isSafeInteger(startBlock) || startBlock < 0 || !Number.isSafeInteger(maxEvents) || maxEvents <= 0 ||
        typeof localPeerId !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{1,64}$/.test(localPeerId) ||
        !Array.isArray(publishers) || publishers.length > 1000) throw new Error('Invalid replica settings');
    const addresses = publishers.map(publicAddress).sort();
    if (new Set(addresses).size !== addresses.length) throw new Error('Duplicate publisher');
    const identityFor = version => JSON.stringify({ version, chainId, ledgerContract, startBlock, localPeerId, addresses });
    const identity = identityFor(1);
    if (maxPinnedBytes !== undefined) validateBudget(maxPinnedBytes);
    const replica = maxPinnedBytes === undefined ? null : createReplica({ evidence, localPeerId,
        publishers: addresses, directory: resolve(directory) });
    const { path, created } = privateFile(resolve(directory), create);
    const db = new DatabaseSync(path);
    const prepare = sql => db.prepare(sql);
    try {
        db.exec('PRAGMA locking_mode=EXCLUSIVE; PRAGMA synchronous=EXTRA; PRAGMA fullfsync=ON; BEGIN EXCLUSIVE');
        if (created) {
            db.exec(`CREATE TABLE cursor (identity TEXT NOT NULL, nextBlock INTEGER NOT NULL,
                        lastHash TEXT, finalized INTEGER, finalizedHash TEXT) STRICT;
                     CREATE TABLE events (transactionHash TEXT NOT NULL, logIndex INTEGER NOT NULL,
                        block INTEGER NOT NULL, blockHash TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'pending',
                        PRIMARY KEY (transactionHash, logIndex), UNIQUE (block, logIndex)) STRICT`);
            prepare('INSERT INTO cursor (identity, nextBlock) VALUES (?, ?)').run(identity, startBlock);
        }
        const rows = prepare('SELECT * FROM cursor LIMIT 2').all();
        if (rows.length !== 1) throw new Error('Replica identity mismatch');
        if (replica && rows[0].identity === identity) upgradeRetention(db, identityFor(2));
        else if (rows[0].identity !== identityFor(replica ? 2 : 1)) throw new Error('Replica identity mismatch');
        const work = replica ? retention(db, replica, maxPinnedBytes) : {};
        if (prepare(`SELECT 1 FROM events GROUP BY transactionHash HAVING min(block) <> max(block) LIMIT 1`).get()) {
            throw new Error('Conflicting replica transaction blocks');
        }
        const { nextBlock, lastHash, finalized, finalizedHash } = rows[0];
        if (nextBlock < startBlock || (nextBlock === startBlock) !== (lastHash === null) ||
            (finalized === null) !== (finalizedHash === null) ||
            (lastHash !== null && (finalized === null || nextBlock - 1 > finalized))) throw new Error('Invalid replica cursor');
        db.exec('COMMIT');
        const cursor = prepare('SELECT nextBlock, lastHash, finalized, finalizedHash FROM cursor');
        const count = prepare('SELECT count(*) AS total FROM events');
        const prior = prepare('SELECT block FROM events WHERE transactionHash = ? LIMIT 1');
        const record = prepare('INSERT INTO events (transactionHash, logIndex, block, blockHash) VALUES (?, ?, ?, ?)');
        const advance = prepare('UPDATE cursor SET nextBlock = ?, lastHash = ? WHERE nextBlock = ?');
        const pending = prepare(`SELECT transactionHash, logIndex, block, blockHash FROM events
            WHERE state = 'pending' ORDER BY block, logIndex LIMIT 32`);
        function progress() {
            return { ...cursor.get(), events: count.get().total };
        }
        // The highest observed finalized head can be far ahead of the last complete page.
        function observe(head, hash) {
            prepare('UPDATE cursor SET finalized = ?, finalizedHash = ?').run(head, hash);
        }
        function commit(from, to, hash, positions) {
            // A capacity pause allows repairs to continue. Conflicting history must stop them.
            const heights = new Map();
            for (const { transactionHash, block } of positions) {
                const seen = heights.get(transactionHash) ?? prior.get(transactionHash)?.block;
                if (seen !== undefined && seen !== block) throw new TransactionBlockConflict(transactionHash, seen, block);
                heights.set(transactionHash, block);
            }
            if (positions.length > maxEvents - count.get().total) throw new ScanPause('event_limit');
            db.exec('BEGIN IMMEDIATE');
            try {
                for (const { transactionHash, logIndex, block, blockHash } of positions) {
                    record.run(transactionHash, logIndex, block, blockHash);
                }
                if (!advance.run(to + 1, hash, from).changes) throw new Error('Stale replica cursor');
                db.exec('COMMIT');
            } catch (error) {
                if (db.isTransaction) db.exec('ROLLBACK');
                throw error;
            }
        }
        let busy = false;
        async function scan(signal) {
            if (busy) throw new Error('Replica scan already running');
            busy = true;
            try {
                await scanPage(config, cursor.get(), observe, commit, signal);
                const result = progress();
                return { ...result, status: result.nextBlock > result.finalized ? 'caught_up' : 'more' };
            } catch (error) {
                const reason = error instanceof ScanPause ? error.message :
                    error.code === 'ERR_SQLITE_ERROR' ? 'journal_error' : 'discovery_failed';
                const result = { ...progress(), status: 'paused', reason };
                if (error instanceof TransactionBlockConflict) result.transactionBlockConflict = error.details;
                return result;
            } finally { busy = false; }
        }
        return { ...work, scan, progress, pendingBatch: () => pending.all(), close: () => db.close() };
    } catch (error) {
        db.close();
        throw error;
    }
}
