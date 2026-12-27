import { verifySignedMessage } from '@oyaprotocol/messages';
import { readEvidenceBytes } from '../ledger-evidence.mjs';
import { receiptBlockCid } from '../retrieval-attestation.mjs';
import { validateJob, reject } from './protocol.mjs';

// Rebuild the signed message from the inbox job so the worker can only
// ask the hosted store to pin the exact bytes the signer approved.
export async function retainPublication(job, cid, config, fetchImpl = fetch) {
    await validateJob(job, { ...config, maxTextBytes: 8192, checkExpiry: false });
    const { text, signer, signature } = verifySignedMessage(job.message);
    const bytes = Buffer.from(JSON.stringify({ text, signer, signature }));
    if (receiptBlockCid(bytes) !== cid) reject(409, 'publication_mismatch');
    const signal = AbortSignal.timeout(5000);
    const rpc = (path, body) => readEvidenceBytes({ url: 'http://publication.invalid:5001' },
        '/api/v0/' + path, body, signal, 5000, { fetchImpl, maxBytes: 65536 });
    const form = new FormData();
    form.append('file', new Blob([bytes]), 'message.json');
    try {
        const stored = JSON.parse(await rpc('block/put?cid-codec=raw&pin=true', form));
        if (stored.Key !== cid) throw new Error();
        const pins = JSON.parse(await rpc(`pin/ls?arg=${cid}&type=recursive`));
        if (pins.Keys?.[cid]?.Type !== 'recursive') throw new Error();
        if (!(await rpc(`block/get?arg=${cid}&offline=true`)).equals(bytes)) throw new Error();
    } catch {
        reject(503, 'publication_unavailable');
    }
}
