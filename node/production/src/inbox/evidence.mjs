import { createHmac, timingSafeEqual } from 'node:crypto';
import { assertCanonicalCid } from '@oyaprotocol/utils';
import { rawCidDigest, readEvidenceBytes } from '../ledger-evidence.mjs';
import { receiptBlockCid } from '../retrieval-attestation.mjs';
import { token } from './config.mjs';
import { reject } from './protocol.mjs';

export const evidencePath = '/v1/worker/evidence';
const cat = evidencePath + '/api/v0/cat?arg=';

// Both hosts already hold the same random worker secret. A separate purpose and
// queue bind this capability to reads. The dot is outside the worker token alphabet.
export function evidenceAuthorization(workerToken, target) {
    const digest = createHmac('sha256', token(workerToken))
        .update('oya/mycelium/evidence/v1\0' + target).digest('base64url');
    return 'Bearer evidence.' + digest;
}

// Only raw blocks have identical block/get and cat bytes. Rebuild the request
// without any client headers, body, path or Kubo options.
export function createEvidenceReader(workerToken, target, fetchImpl = globalThis.fetch) {
    const expected = Buffer.from(evidenceAuthorization(workerToken, target));
    let active = 0;
    return async (request, response) => {
        const supplied = Buffer.from(request.headers.authorization ?? '');
        if (request.headersDistinct.authorization?.length !== 1 ||
            supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
            reject(401, 'evidence_auth_required');
        }
        if (!request.url.startsWith(cat)) reject(404, 'not_found');
        if (request.headers['transfer-encoding'] || (request.headers['content-length'] ?? '0') !== '0') {
            reject(400, 'unexpected_body');
        }
        const cid = request.url.slice(cat.length);
        try {
            if (cid.length !== 59 || !rawCidDigest(assertCanonicalCid(cid, 'cid'))) throw new Error();
        } catch { reject(400, 'invalid_evidence_cid'); }
        if (active >= 2) reject(503, 'evidence_busy');
        active++;
        const controller = new AbortController();
        const cancel = () => controller.abort();
        response.once('close', cancel);
        try {
            const bytes = await readEvidenceBytes({ url: 'http://publication.invalid:5001' },
                '/api/v0/block/get?arg=' + cid, undefined, controller.signal, 8000, { fetchImpl });
            if (receiptBlockCid(bytes) !== cid) throw new Error();
            response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': bytes.length,
                'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
            response.end(bytes);
        } catch { reject(503, 'evidence_unavailable'); }
        finally { response.off('close', cancel); active--; }
    };
}
