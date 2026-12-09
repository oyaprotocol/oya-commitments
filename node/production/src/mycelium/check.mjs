import { getAddress } from 'ethers';
import { ledgerEvidenceSettings } from '../ledger-evidence.mjs';
import { myceliumAddresses } from '../public-settings.mjs';
import { loggedPeerJobStatus, peerDestination, PeerSendError } from '../peers/send.mjs';

/** Pin one UTC day's expected routes and challenges before any signing or I/O. */
export function createMyceliumCheck({ day, roster, sender, settings }) {
    if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
        new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10) !== day) throw new Error('Invalid Mycelium day.');
    if (!Array.isArray(roster)) throw new Error('Invalid Mycelium roster.');
    sender = getAddress(sender).toLowerCase();
    if (!myceliumAddresses(roster).some(address => address.toLowerCase() === sender)) {
        throw new Error('The sender is not designated in this registry.');
    }
    settings = structuredClone(settings);
    const { chainId, ledgerContract } = ledgerEvidenceSettings(settings);
    const signals = Object.freeze(roster.map(record => {
        const route = peerDestination(record);
        return Object.freeze({ ...route, text: `Mycelium ${day} ${chainId} ${ledgerContract} ${sender} ${route.nodeAddress}` });
    }));

    async function entryFor(expected, file, signal) {
        const node = expected.nodeAddress;
        if (!file) return { node, status: 'no_saved_job' };
        try {
            const { reported, evidence } = await loggedPeerJobStatus(file, settings, { signal, checkSaved({ destination, job }) {
                if (destination.nodeAddress !== node || destination.origin !== expected.origin || destination.target !== expected.target ||
                    job.message.signer.toLowerCase() !== sender || job.message.text !== expected.text) {
                    throw new Error('Saved job does not match the scheduled signal.');
                }
            } });
            if (reported.execution !== 'logged') return { node, status: reported.execution };
            if (evidence.status === 'verified') return { node, tx: evidence.transactionHash };
            const status = evidence.status === 'mismatch' || evidence.status === 'unavailable' ? `evidence_${evidence.status}` : 'unverified';
            return { node, status };
        } catch (error) {
            if (error instanceof PeerSendError && error.code === 'invalid_saved_job') return { node, status: error.code };
            throw error;
        }
    }

    return Object.freeze({ signals,
        async report(savedFileFor, abortSignal) {
            const validated = [], unconfirmed = [];
            for (const expected of signals) {
                abortSignal.throwIfAborted();
                const entry = await entryFor(expected, savedFileFor(expected.nodeAddress), abortSignal);
                abortSignal.throwIfAborted();
                if (Object.hasOwn(entry, 'tx')) validated.push(entry);
                else unconfirmed.push(entry);
            }
            return { version: 1, day, sender, chainId, ledgerContract, validated, unconfirmed };
        },
    });
}
