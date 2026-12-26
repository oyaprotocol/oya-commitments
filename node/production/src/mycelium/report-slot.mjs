import { assertCanonicalCid } from '@oyaprotocol/utils';
import { digest, reject, validateTransaction } from '../inbox/protocol.mjs';

function checkExecution(store, execution) {
    if (execution?.mode !== 'ledger' || digest(execution) !== digest(store.config.execution)) reject(409, 'execution_identity_mismatch');
}

function checkDay(day) {
    if (typeof day !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(day) || !Number.isFinite(Date.parse(day)) ||
        new Date(day).toISOString().slice(0, 10) !== day) reject(400, 'invalid_report_day');
}

// The target lock and one-pending constraint serialize reservations. A report date
// labels the bytes; it is not evidence of which transaction the writer prepared last.
export async function readReportSlot(store, execution, day) {
    checkExecution(store, execution);
    if (day !== null) checkDay(day);
    const { rows: [row] } = await store.pool.query(`SELECT t.claim_revision::text AS revision,
        r.day, r.cid, r.transaction, r.completed FROM oya_inbox_targets t LEFT JOIN (
            SELECT to_char(day, 'YYYY-MM-DD') AS day, cid,
                CASE WHEN day=$2::date THEN transaction_data END AS transaction, result IS NOT NULL AS completed
            FROM oya_mycelium_reports WHERE target=$1 ORDER BY (result IS NULL) DESC, reservation_id DESC LIMIT 1
        ) r ON TRUE WHERE t.target=$1`, [store.config.target, day]);
    const { revision: claimRevision, ...latest } = row;
    const report = latest.day === null ? null : latest.day === day ? latest : { day: latest.day };
    return { report, claimRevision };
}

// Fresh admission only. Recovery never enters this path.
export function openReportSlot(store, execution, day, cid) {
    checkExecution(store, execution);
    checkDay(day);
    try { assertCanonicalCid(cid, 'report CID'); } catch { reject(400, 'invalid_report_cid'); }
    const target = store.config.target;
    return {
        async reserve(claimRevision, previous = null) {
            if (typeof claimRevision !== 'string' || !/^(0|[1-9][0-9]{0,18})$/.test(claimRevision)) reject(400, 'invalid_claim_revision');
            if (previous !== null) {
                checkDay(previous?.day);
                if (Object.keys(previous).length !== 2 || typeof previous.transactionHash !== 'string' ||
                    !/^0x[0-9a-f]{64}$/.test(previous.transactionHash)) reject(400, 'invalid_report_checkpoint');
            }
            return store.locked(async db => {
                const { rows: [state] } = await db.query(`SELECT current_setting('transaction_isolation') AS isolation,
                    (SELECT cid FROM oya_mycelium_reports WHERE target=$1 AND day=$2) AS cid,
                    (SELECT json_build_object('day', to_char(day, 'YYYY-MM-DD'), 'transactionHash', transaction_data->>'transactionHash')
                     FROM oya_mycelium_reports WHERE target=$1 AND result IS NOT NULL ORDER BY reservation_id DESC LIMIT 1) AS previous,
                    EXISTS (SELECT 1 FROM oya_mycelium_reports WHERE target=$1 AND day>$2) AS newer_day`, [target, day]);
                if (state.isolation !== 'read committed') reject(409, 'unsupported_report_isolation');
                if (state.cid !== null) {
                    if (state.cid !== cid) reject(409, 'report_cid_changed');
                    reject(409, 'report_already_reserved');
                }
                if (state.newer_day) reject(409, 'report_day_out_of_order');
                // The writer's earlier read may precede a different completed reservation.
                if (digest(state.previous) !== digest(previous)) reject(409, 'report_history_changed');
                const { rowCount } = await db.query(`INSERT INTO oya_mycelium_reports(target,day,cid)
                    SELECT $1,$2::date,$3 FROM oya_inbox_targets WHERE target=$1 AND claim_revision::text=$4
                    AND NOT EXISTS (SELECT 1 FROM oya_inbox_jobs WHERE target=$1 AND status='processing')
                    AND NOT EXISTS (SELECT 1 FROM oya_mycelium_reports WHERE target=$1 AND result IS NULL)`, [target, day, cid, claimRevision]);
                // Give the locked target a new row version. A waiting claim with an older
                // repeatable snapshot must abort, even when it runs pre-report inbox code.
                if (rowCount) await db.query('UPDATE oya_inbox_targets SET execution=execution WHERE target=$1', [target]);
                return rowCount === 1;
            });
        },
        async checkpoint({ transaction }) {
            if (typeof transaction?.rawTransaction !== 'string') reject(400, 'invalid_report_checkpoint');
            validateTransaction(transaction, cid, execution);
            const saved = { transactionHash: transaction.transactionHash, rawTransaction: transaction.rawTransaction };
            await store.locked(async db => {
                const { rowCount } = await db.query(`UPDATE oya_mycelium_reports SET transaction_data=$4
                    WHERE target=$1 AND day=$2 AND cid=$3 AND result IS NULL
                    AND (transaction_data IS NULL OR transaction_data=$4::jsonb)`, [target, day, cid, saved]);
                if (!rowCount) reject(409, 'report_checkpoint_conflict');
            });
        },
        async complete(result) {
            if (result?.cid !== cid || typeof result.transactionHash !== 'string' || !/^0x[0-9a-f]{64}$/.test(result.transactionHash) ||
                (result.status !== 'logged' && !(result.status === 'failed' && result.error === 'transaction_reverted'))) {
                reject(400, 'invalid_report_result');
            }
            const clean = { status: result.status, cid, transactionHash: result.transactionHash,
                ...(result.status === 'failed' ? { error: 'transaction_reverted' } : {}) };
            await store.locked(async db => {
                const { rowCount } = await db.query(`UPDATE oya_mycelium_reports SET result=$4
                    WHERE target=$1 AND day=$2 AND cid=$3 AND transaction_data->>'transactionHash'=$5
                    AND (result IS NULL OR result=$4::jsonb)`, [target, day, cid, clean, clean.transactionHash]);
                if (!rowCount) reject(409, 'report_checkpoint_conflict');
            });
        },
    };
}
