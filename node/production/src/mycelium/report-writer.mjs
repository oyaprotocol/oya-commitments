import { Transaction } from 'ethers';
import { publishToIpfs, readIpfsBytes } from '@oyaprotocol/ipfs';
import { logCheckpointedCid } from '../inbox/processor.mjs';
import { executionIdentity } from '../inbox/protocol.mjs';
import { receiptBlockCid } from '../retrieval-attestation.mjs';
import { validateInspection } from '../inbox/inspection.mjs';
import { ledgerEvidenceSettings } from '../ledger-evidence.mjs';
import { readFrozenOutcome, recoverReport } from './recover-report.mjs';

function invalidAck() { throw new Error('Missing or inconsistent report acknowledgement. Reconcile the original attempt.'); }
async function writeReport(api, action, scope, payload, signal) {
    const reply = await api('/v1/worker/report/' + action, { ...scope, ...payload }, signal);
    const fields = { publish: ['content'], reserve: ['reserved'], checkpoint: ['saved'], complete: ['completed', 'status'] }[action];
    if (reply?.target !== scope.target || reply.day !== scope.day || reply.cid !== scope.cid ||
        Object.keys(reply).length !== 3 + fields.length || !fields.every(key => Object.hasOwn(reply, key))) invalidAck();
    return reply;
}

// This step needs evidence of an already mined outcome, not a signer or broadcast transport.
export async function completeFrozenReport({ api, scope, frozen, settings, result, signal }) {
    const { execution, cid } = scope, evidence = ledgerEvidenceSettings(settings);
    if (result.cid !== cid || receiptBlockCid(Buffer.from(frozen)) !== cid ||
        evidence.chainId !== execution.chainId || evidence.ledgerContract !== execution.ledgerContract ||
        !(result.status === 'logged' || (result.status === 'failed' && result.error === 'transaction_reverted'))) {
        throw new Error('Report outcome does not match the frozen report and Ledger.');
    }
    const checked = await readFrozenOutcome({ frozen, transactionHash: result.transactionHash, nodeAddress: execution.nodeAddress,
        cid, settings, signal, reverted: result.status === 'failed' });
    if (checked.error) throw new Error(checked.error);
    const ack = await writeReport(api, 'complete', scope, { result }, signal);
    if (ack.completed !== result.transactionHash || ack.status !== result.status) invalidAck();
    return ack;
}

// Private integration entry for a fresh attempt on one dedicated target. The observer has no writer.
export async function logFrozenReport({ journal, day, api, target, config, settings, signer, fetch = globalThis.fetch, signal, approvedRevision }) {
    const execution = executionIdentity(config, signer.address), { limits } = config;
    const { cid, local, frozen } = journal.freshReport(day, execution, target);
    const content = Buffer.from(frozen);
    if (receiptBlockCid(content) !== cid) throw new Error('Frozen Mycelium bytes differ from the journal CID.');
    settings = structuredClone(settings);
    const evidence = ledgerEvidenceSettings(settings);
    if (evidence.chainId !== execution.chainId || evidence.ledgerContract !== execution.ledgerContract) throw new Error('Report reader and writer target different Ledgers.');
    const { previous, claimRevision } = await recoverReport({ api, target, execution, limits, local, signal, requireWrites: true, beforeDay: day });
    if (approvedRevision !== undefined && claimRevision !== approvedRevision) return null;
    const scope = { target, execution, day, cid };
    signal?.throwIfAborted();
    // Skip a known busy target. An ordinary claim during the pin can still win reserve() below.
    if (validateInspection(await api('/v1/worker/inspect', { target }, signal), target).counts.processing !== 0) return null;
    const ipfs = { config: { ...config.ipfs, maxRetries: 0 }, signal,
        fetch: (url, req) => fetch(url, { ...req, redirect: 'error' }) };
    const added = await publishToIpfs({ ...ipfs, content, filename: `${day}.json`, mediaType: 'application/json' });
    if (added.cid !== cid) throw new Error('IPFS returned a different CID for the frozen Mycelium report.');
    const { bytes } = await readIpfsBytes({ ...ipfs, cid, maxBytes: content.length });
    if (!content.equals(bytes)) throw new Error('IPFS bytes differ from the frozen Mycelium report.');
    signal?.throwIfAborted();
    const encoded = content.toString('base64');
    const hosted = await writeReport(api, 'publish', scope, { content: encoded }, signal);
    if (hosted.content !== encoded) invalidAck();
    signal?.throwIfAborted();
    // Use the ordinary worker's exact balance and fee checks before occupying the target.
    // A job that finished during the quote also invalidates the quote's pending nonce.
    const reservedSigner = {
        address: signer.address,
        async signTransaction(tx, operationSignal) {
            operationSignal.throwIfAborted();
            const { reserved } = await writeReport(api, 'reserve', scope, { previous, claimRevision }, operationSignal);
            if (reserved === false) throw new Error('Inbox work changed during the report quote.');
            if (reserved !== true) invalidAck();
            operationSignal.throwIfAborted();
            const quoted = Transaction.from(tx).unsignedSerialized;
            const { rawTransaction, transactionHash } = await signer.signTransaction(tx, operationSignal);
            if (Transaction.from(rawTransaction).unsignedSerialized !== quoted) {
                throw new Error('The signed transaction differs from the report quote. Reconcile the signer history.');
            }
            return { rawTransaction, transactionHash };
        },
    };
    const result = await logCheckpointedCid({ cid, config, signer: reservedSigner, fetch, signal, save: async ({ transaction }) => {
        // A failure or unknown acknowledgement on either side leaves the reservation in place.
        journal.recordReportAttempt(day, transaction, limits);
        if ((await writeReport(api, 'checkpoint', scope, { transaction }, signal)).saved !== transaction.transactionHash) invalidAck();
    } });
    await completeFrozenReport({ api, scope, frozen, settings, result, signal });
    return result;
}
