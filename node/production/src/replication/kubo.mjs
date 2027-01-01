import { createHash } from 'node:crypto';
import { CID } from 'multiformats/cid';
import { statfs } from 'node:fs/promises';
import { assertCanonicalCid } from '@oyaprotocol/utils';
import { EVIDENCE_BODY_LIMIT, evidenceJson, rawCidDigest, readEvidenceBytes } from '../ledger-evidence.mjs';

// Only cat (in verifyLedgerSnapshot) may fetch from a peer. A pin must not
// silently repeat that transfer if GC races the reservation.
export function replicaKubo({ ipfs, requestTimeoutMs }, localPeerId, directory) {
    const url = new URL(ipfs.url);
    if (!['127.0.0.1', '[::1]'].includes(url.hostname) || ipfs.url !== url.origin ||
        typeof localPeerId !== 'string' || !localPeerId) throw new Error('Expected a local Kubo identity and API');
    async function read(route, signal, missingMessage) {
        // Kubo 0.43 returns HTTP 500 for both absence and daemon failures.
        // Read the error through the same bounded stream and match only this CID.
        let kuboError = false;
        const bytes = await readEvidenceBytes(ipfs, `/api/v0/${route}`, undefined, signal, requestTimeoutMs, {
            async fetchImpl(...args) {
                const response = await fetch(...args);
                if (!missingMessage || response.status !== 500) return response;
                kuboError = true;
                return new Response(response.body, { headers: response.headers });
            },
        });
        if (!kuboError) return bytes;
        const error = evidenceJson(bytes);
        if (error?.Type === 'error' && error.Code === 0 && error.Message === missingMessage) return null;
        throw new Error('Kubo error');
    }

    const identityUnavailable = new Error('Kubo identity unavailable');
    async function samePeer(signal) {
        const reply = await read('id', signal).then(evidenceJson).catch(() => null);
        if (typeof reply?.ID !== 'string' || !reply.ID.trim()) throw identityUnavailable;
        return reply.ID === localPeerId;
    }

    async function beforeFetch(signal) {
        try {
            if (!await samePeer(signal)) return 'identity_mismatch';
            const { bavail, bsize } = await statfs(directory, { bigint: true });
            const { RepoSize, StorageMax } = evidenceJson(await read('repo/stat?size-only=true', signal));
            if (!Number.isSafeInteger(RepoSize) || RepoSize < 0 || !Number.isSafeInteger(StorageMax) || StorageMax <= 0) {
                return 'capacity_unknown';
            }
            if (bavail * bsize < BigInt(EVIDENCE_BODY_LIMIT) || StorageMax - RepoSize < EVIDENCE_BODY_LIMIT) {
                return 'low_space';
            }
        } catch (error) {
            return error === identityUnavailable ? 'identity_unavailable' : 'capacity_unknown';
        }
    }

    async function pinned(cid, signal) {
        const bytes = await read(`pin/ls?arg=${cid}&offline=true`, signal, `path '${cid}' is not pinned`);
        if (bytes === null) return false;
        const type = evidenceJson(bytes).Keys[cid].Type;
        if (type === 'indirect') return false;
        // A parent can be unpinned independently. Reject malformed replies before writing.
        const prefix = 'indirect through ';
        if (type.startsWith(prefix)) {
            CID.parse(type.slice(prefix.length));
            return false;
        }
        if (type !== 'direct' && type !== 'recursive') throw new Error('Unknown pin');
        return true;
    }

    // Audit and lost-reply recovery use the same proof. Only a new verified
    // transfer with a committed reservation may request a missing pin.
    async function check(cid, signal, add = false) {
        try {
            const digest = rawCidDigest(assertCanonicalCid(cid, 'cid'));
            if (!digest) throw new Error('Expected raw CID');
            if (!await samePeer(signal)) return 'identity_mismatch';
            let hasPin = await pinned(cid, signal);
            if (!hasPin && add) {
                // A replacement daemon can answer the lookup. Check again before writing.
                if (!await samePeer(signal)) return 'identity_mismatch';
                const { Pins } = evidenceJson(await read(`pin/add?arg=${cid}&offline=true`, signal));
                if (!Array.isArray(Pins) || Pins.length !== 1 || Pins[0] !== cid) return 'pin_uncertain';
                hasPin = await pinned(cid, signal);
            }
            if (!hasPin) return await samePeer(signal) ? 'pin_missing' : 'identity_mismatch';
            const bytes = await read(`block/get?arg=${cid}&offline=true`, signal,
                `block was not found locally (offline): ipld: could not find ${cid}`);
            if (!await samePeer(signal)) return 'identity_mismatch';
            if (bytes === null) return 'block_missing';
            if (createHash('sha256').update(bytes).digest('hex') !== digest) return 'conflict';
            return 'pinned';
        } catch { return 'pin_uncertain'; }
    }
    return { beforeFetch, check };
}
