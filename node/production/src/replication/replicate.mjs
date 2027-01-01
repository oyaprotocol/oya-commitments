import { SEPOLIA_DEFAULTS } from '../defaults.mjs';
import { parseBatchManifest } from '../batch-evidence.mjs';
import { ledgerEvidenceSettings, rawCidDigest, verifyLedgerSnapshot } from '../ledger-evidence.mjs';
import { publicAddress } from '../public-settings.mjs';
import { checkMessageBytes } from '../verify-ledger.mjs';
import { replicaKubo } from './kubo.mjs';

const retry = reason => ({ status: 'retry', reason });
const reject = reason => ({ status: 'rejected', reason });
const eligible = (publishers, event) => publishers.has(event.nodeAddress);

export function createReplica({ evidence, localPeerId, publishers, directory }) {
    const settings = { ...evidence };
    const config = ledgerEvidenceSettings(settings);
    if (config.chainId !== SEPOLIA_DEFAULTS.chainId || config.ledgerContract !== publicAddress(SEPOLIA_DEFAULTS.ledgerContract)) {
        throw new Error('Expected the Sepolia Ledger');
    }
    const registered = new Set(publishers.map(publicAddress));
    const kubo = replicaKubo(config, localPeerId, directory);
    function deadline(signal) {
        const timer = AbortSignal.timeout(config.timeoutMs);
        return signal ? AbortSignal.any([signal, timer]) : timer;
    }

    async function copy({ transactionHash, logIndex, block, blockHash, cid: savedCid }, reserve, signal) {
        if (!Number.isSafeInteger(block) || block < 0) return retry('position_mismatch');
        const limit = deadline(signal);
        let skipped;
        const identity = { transactionHash, logIndex, cid: savedCid ?? undefined };
        const { report, content } = await verifyLedgerSnapshot(identity, settings, {
            signal: limit, returnContent: true,
            async shouldFetchContent(cid, height, event) {
                const atIndex = event.transactionAtIndex;
                if (height !== BigInt(block) || event.blockHash !== blockHash ||
                    typeof atIndex !== 'string' || atIndex.toLowerCase() !== transactionHash) {
                    skipped = retry('position_mismatch');
                } else if (!eligible(registered, event)) skipped = reject('unregistered');
                else if (rawCidDigest(cid) === null) skipped = reject('unsupported_codec');
                else {
                    const pause = await kubo.beforeFetch(limit);
                    if (pause) skipped = retry(pause);
                }
                return !skipped;
            },
        });
        if (skipped) return skipped;
        const oversize = report.stage === 'content' && report.reason === 'body_limit';
        const conflict = report.reason === 'cid_content';
        if (report.status === 'verified' || oversize || conflict) {
            // A replacement Kubo's response must not end retries or commit a reservation.
            const pause = await kubo.afterFetch(limit);
            if (pause) return retry(pause);
            if (oversize) return reject('oversize');
            if (conflict) return { status: 'conflict', cid: report.cid };
        } else {
            // An undecodable claim is not a failed download. Keep it open for RPC reconciliation.
            if (report.stage === 'event' && report.reason === 'malformed_evidence') return retry('malformed_claim');
            if (report.reason === 'block_missing') return retry('ledger_block_missing');
            return retry(report.reason);
        }
        const { reason } = checkMessageBytes(content);
        if (reason) {
            try { parseBatchManifest(content); }
            catch { return reject(reason); }
            return reject('batch');
        }
        const { cid } = report;
        // The owner must commit pin_pending once per CID before returning true.
        // Journal failures propagate to the owner. Never guess whether they landed.
        limit.throwIfAborted();
        if (await reserve(cid, content.length) !== true) return { status: 'capacity', cid };
        const status = await kubo.check(cid, limit, true);
        if (status === 'pinned' || status === 'conflict') return { status, cid };
        return { ...retry(status), cid };
    }

    return { copy, audit: (cid, signal) => kubo.check(cid, deadline(signal)) };
}
