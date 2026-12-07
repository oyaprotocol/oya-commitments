import { getAddress } from 'ethers';
import { ledgerEvidenceSettings } from '../ledger-evidence.mjs';
import { myceliumAddresses } from '../public-settings.mjs';
import { loggedPeerJobStatus, peerDestination, PeerSendError } from '../peers/send.mjs';

/** Pin one UTC day's expected routes and challenges before any signing or I/O. */
export function createMyceliumCheck({ day, roster, sender, settings }) {
    if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
        new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10) !== day) throw new Error('Invalid Mycelium day.');
    if (!Array.isArray(roster) || roster.length > 1000) throw new Error('Invalid Mycelium roster.');
    sender = getAddress(sender).toLowerCase();
    if (!myceliumAddresses(roster).some(address => address.toLowerCase() === sender)) {
        throw new Error('The sender is not designated in this registry.');
    }
    settings = structuredClone(settings);
    const { chainId, ledgerContract } = ledgerEvidenceSettings(settings);
    const probes = Object.freeze(roster.map(record => {
        const route = peerDestination(record);
        return Object.freeze({ ...route, text: `Mycelium ${day} ${chainId} ${ledgerContract} ${sender} ${route.nodeAddress}` });
    }));

    // Read the original status. No key, resubmission or transaction is involved.
    async function observe(probe, file, signal) {
        const { reported, evidence } = await loggedPeerJobStatus(file, settings, { signal, checkSaved({ destination, job }) {
            if (destination.nodeAddress !== probe.nodeAddress || destination.origin !== probe.origin ||
                destination.target !== probe.target || job.message.signer.toLowerCase() !== sender ||
                job.message.text !== probe.text) throw new Error('Saved job does not match the scheduled probe.');
        } });
        if (reported.execution !== 'logged') return { outcome: reported.execution };
        if (evidence.status === 'verified') return { outcome: 'verified', transactionHash: evidence.transactionHash };
        return { outcome: evidence.status === 'mismatch' ? 'evidence_mismatch' :
            evidence.status === 'unavailable' ? 'evidence_unavailable' : 'unverified' };
    }

    return Object.freeze({ probes,
        // The caller supplies the run deadline and may also cancel during shutdown.
        async report(savedFileFor, signal) {
            const validated = [], unconfirmed = [];
            for (const probe of probes) {
                signal.throwIfAborted();
                const file = savedFileFor(probe.nodeAddress);
                let result = { outcome: 'no_saved_job' };
                if (file) {
                    try { result = await observe(probe, file, signal); }
                    catch (error) {
                        if (!(error instanceof PeerSendError) || error.code !== 'invalid_saved_job') throw error;
                        result = { outcome: 'invalid_saved_job' };
                    }
                }
                signal.throwIfAborted();
                if (result.outcome === 'verified') validated.push({ node: probe.nodeAddress, tx: result.transactionHash });
                else unconfirmed.push({ node: probe.nodeAddress, status: result.outcome });
            }
            return { version: 1, day, sender, chainId, ledgerContract, validated, unconfirmed };
        },
    });
}
