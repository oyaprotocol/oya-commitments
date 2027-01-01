const day = 86_400_000;
const isMissing = reason => reason === 'block_missing' || reason === 'pin_missing';

// Run inside the scanner's opening transaction, after checking the original binding.
export function upgradeRetention(db, identity) {
    if (db.prepare("SELECT 1 FROM events WHERE state <> 'pending' LIMIT 1").get()) {
        throw new Error('Unexpected pre-upgrade replica work');
    }
    db.exec(`ALTER TABLE cursor ADD COLUMN turn INTEGER NOT NULL DEFAULT 0;
             ALTER TABLE events ADD COLUMN cid TEXT;
             ALTER TABLE events ADD COLUMN charged INTEGER CHECK (charged IS NULL OR (charged > 0 AND cid IS NOT NULL));
             ALTER TABLE events ADD COLUMN needed INTEGER;
             ALTER TABLE events ADD COLUMN reason TEXT;
             ALTER TABLE events ADD COLUMN verified INTEGER;
             ALTER TABLE events ADD COLUMN audited INTEGER;
             ALTER TABLE events ADD COLUMN missing TEXT;
             ALTER TABLE events ADD COLUMN due INTEGER NOT NULL DEFAULT 0;
             ALTER TABLE events ADD COLUMN failures INTEGER NOT NULL DEFAULT 0;
             CREATE UNIQUE INDEX reservation ON events(cid) WHERE charged IS NOT NULL;
             CREATE INDEX work ON events(state, due, block, logIndex);
             CREATE INDEX quarantine ON events(cid) WHERE state = 'conflict'`);
    db.prepare('UPDATE cursor SET identity = ?').run(identity);
}

export function validateBudget(maxPinnedBytes) {
    if (!Number.isSafeInteger(maxPinnedBytes) || maxPinnedBytes < 1) throw new Error('Invalid replica budget');
}

// The scanner holds the exclusive journal lock. One event owns each reservation.
// Other verified events link to it, without asserting another successful read.
export function retention(db, replica, maxPinnedBytes) {
    validateBudget(maxPinnedBytes);
    const prepare = sql => db.prepare(sql);
    const owner = prepare('SELECT charged FROM events WHERE cid = ? AND charged IS NOT NULL');
    const conflict = prepare("SELECT 1 FROM events WHERE cid = ? AND state = 'conflict' LIMIT 1");
    const used = prepare('SELECT coalesce(sum(charged), 0) AS bytes FROM events').get().bytes;
    let remaining = maxPinnedBytes - used;
    if (remaining < 0) throw new Error('Budget below existing reservations');
    const reserve = prepare(`UPDATE events SET cid = ?, charged = ?, state = 'pin_pending',
        reason = NULL, due = 0, needed = NULL WHERE block = ? AND logIndex = ? AND charged IS NULL`);
    const update = prepare(`UPDATE events SET state = ?, reason = ?, cid = ?, needed = ?,
        verified = ?, audited = ?, missing = ?, due = ?, failures = ? WHERE block = ? AND logIndex = ?`);

    // A later log can expose conflicting bytes before copy asks for a reservation.
    // Quarantine the shared copy, its links and pending work for its CID in one statement.
    // Match the owner by charge so SQLite can use the reservation index.
    const affected = `((charged IS NOT NULL AND state IN ('pinned', 'pin_pending'))
        OR state IN ('capacity', 'retry', 'linked'))`;
    const quarantine = `UPDATE events SET state = 'conflict', reason = NULL, missing = NULL,
        needed = NULL, due = 0, failures = 0`;
    const recordConflict = prepare(`${quarantine}, cid = :cid,
        audited = CASE WHEN block = :block AND logIndex = :logIndex THEN :audited ELSE audited END
        WHERE (block = :block AND logIndex = :logIndex) OR (cid = :cid AND ${affected})`);
    // Older journals can already have a scheduled copy alongside a conflict.
    db.exec(`${quarantine} WHERE ${affected} AND cid IN (SELECT cid FROM events WHERE state = 'conflict')`);

    const rotation = prepare('SELECT turn FROM cursor');
    const advance = prepare('UPDATE cursor SET turn = ?');
    const waiting = prepare(`SELECT * FROM events AS job WHERE state = 'capacity'
        AND (due, block, logIndex) >= (?, ?, ?)
        AND (needed <= ? OR EXISTS (SELECT 1 FROM events WHERE cid = job.cid AND charged IS NOT NULL))
        ORDER BY due, block, logIndex LIMIT 1`);
    const lanes = [
        prepare("SELECT * FROM events WHERE state = 'pending' ORDER BY due, block, logIndex LIMIT 1"),
        prepare(`SELECT * FROM events WHERE state IN ('retry', 'pin_pending') AND due <= ?
            ORDER BY due, block, logIndex LIMIT 1`),
        prepare("SELECT * FROM events WHERE state = 'pinned' AND due <= ? ORDER BY due, block, logIndex LIMIT 1"),
        waiting,
    ];
    let waitingFrom = [0, 0, 0];
    function next() {
        const { turn } = rotation.get();
        const now = Date.now();
        const args = [[], [now], [now], waitingFrom && [...waitingFrom, remaining]];
        for (let offset = 0; offset < lanes.length; offset++) {
            const index = (turn + offset) % lanes.length;
            const lane = lanes[index];
            if (!args[index]) continue;
            const event = lane.get(...args[index]);
            // Until reopen, free bytes only decrease. Skipped CIDs have no owner
            // and cannot fit. Include the selected row in case work is interrupted.
            if (lane === waiting) waitingFrom = event ? [event.due, event.block, event.logIndex] : null;
            if (!event) continue;
            advance.run((index + 1) % lanes.length);
            return event;
        }
    }

    function bindCid(event, cid) {
        if (!cid || (event.cid !== null && event.cid !== cid)) throw new Error('Replica position changed CID');
        event.cid = cid;
    }

    async function transfer(event, signal) {
        const { block, logIndex } = event;
        if (event.charged !== null) {
            const status = await replica.audit(event.cid, signal);
            event.audited = Date.now();
            if (status === 'pinned' || status === 'conflict') return { status };
            if (!isMissing(status)) return { status: 'retry', reason: status };
            // A crash during repair must not leave an observed gap counted as a pin.
            event.missing = status;
            update.run('pin_pending', status, event.cid, null, event.verified, event.audited,
                status, 0, event.failures, block, logIndex);
            signal?.throwIfAborted();
        }
        let refused;
        const result = await replica.copy(event, (cid, bytes) => {
            bindCid(event, cid);
            const existing = owner.get(cid);
            if (existing && existing.charged !== bytes) throw new Error('Replica size mismatch');
            if (conflict.get(cid)) refused = { status: 'conflict' };
            else if (event.charged !== null) return true;
            else if (existing) refused = { status: 'linked' };
            else if (bytes > remaining) refused = { status: 'capacity', needed: bytes };
            else {
                // This single commit precedes the first possible pin. Interrupted
                // writes will select the offline audit path, even on a hard exit.
                if (db.isTransaction || reserve.run(cid, bytes, block, logIndex).changes !== 1) {
                    throw new Error('Reservation failed');
                }
                remaining -= bytes;
                event.charged = bytes;
                return true;
            }
            return false;
        }, signal);
        return refused ?? result;
    }

    let busy = false;
    async function processOne(signal) {
        if (busy) throw new Error('Replica transfer already running');
        signal?.throwIfAborted();
        const event = next();
        if (!event) return { status: 'idle' };
        busy = true;
        try {
            const result = await transfer(event, signal);
            if (result.status === 'conflict') {
                bindCid(event, result.cid ?? event.cid);
                const { block, logIndex, audited, cid } = event;
                recordConflict.run({ block, logIndex, audited, cid });
                return { status: 'conflict', reason: null, block, logIndex };
            }
            // A cancelled request can surface as an ordinary retry. Keep the work
            // due, including any committed reservation, unless we confirmed a loss.
            if (result.status === 'retry' && !isMissing(result.reason)) signal?.throwIfAborted();
            const now = Date.now();
            const pinned = result.status === 'pinned';
            const reserved = event.charged !== null;
            if (pinned && !reserved) throw new Error('Missing reservation');
            // Never discard the charge if fresh evidence contradicts the original admission.
            const retry = result.status === 'retry' || (reserved && result.status === 'rejected');
            const state = retry ? (reserved ? 'pin_pending' : 'retry') : result.status;
            const failures = retry ? Math.min(event.failures + 1, 8) : 0;
            const delay = Math.min(30_000 * 2 ** (failures - 1), 3_600_000);
            const due = retry ? now + delay : pinned ? now + day : 0;
            const reason = result.reason ?? null;
            // The offline check immediately after pinning can also confirm a gap.
            if (reserved && isMissing(reason)) event.missing = reason;
            update.run(state, reason, event.cid ?? result.cid ?? null, result.needed ?? null,
                pinned ? now : event.verified, event.audited, state === 'pin_pending' ? event.missing : null,
                due, failures, event.block, event.logIndex);
            return { status: state, reason, block: event.block, logIndex: event.logIndex };
        } finally { busy = false; }
    }

    function retentionStatus() {
        const counts = prepare('SELECT state, count(*) AS total FROM events GROUP BY state').all();
        const checks = prepare(`SELECT max(audited) AS lastAudit, count(missing) AS missing,
            count(*) FILTER (WHERE reason = 'low_space') AS lowSpace,
            count(*) FILTER (WHERE reason = 'capacity_unknown') AS capacityUnknown,
            min(due) FILTER (WHERE reason IN ('low_space', 'capacity_unknown')) AS spaceRetryDue,
            count(*) FILTER (WHERE state = 'pinned' AND due <= ?) AS auditsDue FROM events`).get(Date.now());
        const oldest = prepare(`SELECT block, logIndex, state, reason, missing FROM events
            WHERE state NOT IN ('pinned','linked','rejected') ORDER BY block, logIndex LIMIT 1`).get();
        const oldestMissing = checks.missing ? prepare(`SELECT block, logIndex, reason, missing FROM events
            WHERE missing IS NOT NULL ORDER BY block, logIndex LIMIT 1`).get() : null;
        return { reservedBytes: maxPinnedBytes - remaining, ...checks, oldest: oldest ?? null, oldestMissing,
            counts: Object.fromEntries(counts.map(row => [row.state, row.total])) };
    }
    return { processOne, retentionStatus };
}
