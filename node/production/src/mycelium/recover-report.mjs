import { createHash } from 'node:crypto';
import { verifyLedgerSnapshot } from '../ledger-evidence.mjs';
import { validateTransaction } from '../inbox/protocol.mjs';
import { receiptBlockCid } from '../retrieval-attestation.mjs';

// A successful receipt alone does not show that a reader can retrieve this report.
export async function readFrozenOutcome({ frozen, transactionHash, nodeAddress, cid, settings, signal, reverted = false }) {
    const bytes = Buffer.from(frozen, 'utf8');
    const { report, content, confirmedRevert } = await verifyLedgerSnapshot({ transactionHash, nodeAddress, cid,
        contentSha256: createHash('sha256').update(bytes).digest('hex') }, settings, { signal, directOutcome: reverted ? 'reverted' : 'logged', returnContent: !reverted });
    signal?.throwIfAborted();
    if (reverted) return confirmedRevert ? { reverted: true } : { error: 'Cannot verify the original reverted Ledger receipt and block.' };
    if (confirmedRevert) return { error: 'The original report transaction failed in the checked block. It did not publish this report.' };
    if (report.status !== 'verified' || report.checks.cidBinding !== 'verified' || !content?.equals(bytes)) {
        return { error: report.stage === 'content' || report.stage === 'complete'
            ? 'Cannot verify the exact frozen report content.' : 'Cannot verify the original direct Ledger receipt, event and block.' };
    }
    return { logIndex: report.logIndex, contentBytes: bytes.length };
}

// local is the independently retained attempt on the signer host, or explicitly null.
// A null result means neither side has a recorded attempt. It is not permission to sign.
export async function recoverReport({ api, target, execution, limits, local, signal, requireWrites = false, beforeDay }) {
    const stop = () => { throw new Error('Report checkpoints disagree or are incomplete. Keep the worker stopped and reconcile the original transaction.'); };
    const predecessor = beforeDay !== undefined;
    if (predecessor && !requireWrites) stop();
    if (execution?.mode !== 'ledger' || !(local === null || typeof local?.day === 'string')) stop();
    if ((requireWrites || limits !== null) && (typeof limits?.gasLimit !== 'bigint' || typeof limits?.feePerGas !== 'bigint')) stop();
    const reply = await api('/v1/worker/report', { target, execution, day: local?.day ?? null }, signal);
    if (requireWrites && reply?.writesEnabled !== true) throw new Error('The inbox has not enabled Mycelium report writes.');
    if (!reply || Object.hasOwn(reply, 'error')) stop();
    const { report, claimRevision } = reply;
    if (predecessor && (typeof claimRevision !== 'string' || !/^(0|[1-9][0-9]{0,18})$/.test(claimRevision))) stop();
    if (report === null && local === null) return predecessor ? { previous: null, claimRevision } : null;
    if (!local || !report || report.day !== local.day || typeof report.completed !== 'boolean' ||
        typeof local.frozen !== 'string' || !/^0x[0-9a-f]{64}$/.test(local.transactionHash) ||
        report.transaction?.transactionHash !== local.transactionHash) stop();
    if (predecessor && !(report.completed && report.day < beforeDay)) stop();
    // Compare the original bytes, including the trailing newline, not reserialized JSON.
    const cid = receiptBlockCid(Buffer.from(local.frozen));
    if (report.cid !== cid) stop();
    // The predecessor binds the next approval. Its signed bytes are history, not a new spend.
    validateTransaction(report.transaction, cid, execution, predecessor ? null : limits);
    const { rawTransaction, transactionHash } = report.transaction;
    if (predecessor) return { previous: { day: local.day, transactionHash }, claimRevision };
    return { day: local.day, cid, transaction: { rawTransaction, transactionHash }, completed: report.completed };
}
