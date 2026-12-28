import { verifySignedMessage } from '@oyaprotocol/messages';
import { EVIDENCE_BODY_LIMIT, readEvidenceBytes } from '../ledger-evidence.mjs';
import { receiptBlockCid } from '../retrieval-attestation.mjs';
import { validateJob, reject } from './protocol.mjs';

// Rebuild the signed message from the inbox job so the worker can only
// ask the hosted store to pin the exact bytes the signer approved.
export async function retainPublication(job, cid, config, fetchImpl = fetch) {
    await validateJob(job, { ...config, maxTextBytes: 8192, checkExpiry: false });
    const { text, signer, signature } = verifySignedMessage(job.message);
    const bytes = Buffer.from(JSON.stringify({ text, signer, signature }));
    if (receiptBlockCid(bytes) !== cid) reject(409, 'publication_mismatch');
    await pinBlock(bytes, cid, fetchImpl, 65536);
}

export async function retainReport({ content, cid, execution, day }, fetchImpl = fetch) {
    const bytes = Buffer.from(content, 'base64');
    try {
        if (bytes.length > EVIDENCE_BODY_LIMIT || bytes.toString('base64') !== content || receiptBlockCid(bytes) !== cid) throw new Error();
        const report = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
        if (report.version !== 1 || report.day !== day || report.sender !== execution.nodeAddress ||
            report.chainId !== execution.chainId || report.ledgerContract.toLowerCase() !== execution.ledgerContract ||
            !Array.isArray(report.validated) || !Array.isArray(report.unconfirmed)) throw new Error();
    } catch { reject(400, 'invalid_report_content'); }
    return pinBlock(bytes, cid, fetchImpl, EVIDENCE_BODY_LIMIT);
}

async function pinBlock(bytes, cid, fetchImpl, maxBytes) {
    const signal = AbortSignal.timeout(5000);
    const rpc = (path, body) => readEvidenceBytes({ url: 'http://publication.invalid:5001' },
        '/api/v0/' + path, body, signal, 5000, { fetchImpl, maxBytes });
    const form = new FormData();
    form.append('file', new Blob([bytes]), 'message.json');
    try {
        const stored = JSON.parse(await rpc('block/put?cid-codec=raw&pin=true', form));
        if (stored.Key !== cid) throw new Error();
        const pins = JSON.parse(await rpc(`pin/ls?arg=${cid}&type=recursive`));
        if (pins.Keys?.[cid]?.Type !== 'recursive') throw new Error();
        const retrieved = await rpc(`block/get?arg=${cid}&offline=true`);
        if (!retrieved.equals(bytes)) throw new Error();
        return retrieved;
    } catch {
        reject(503, 'publication_unavailable');
    }
}
