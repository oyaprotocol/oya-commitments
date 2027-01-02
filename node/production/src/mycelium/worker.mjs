import { constants } from 'node:fs';
import { access, lstat, readFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { assertCanonicalCid } from '@oyaprotocol/utils';

import { SEPOLIA_DEFAULTS } from '../defaults.mjs';
import { inboxUrl, token } from '../inbox/config.mjs';
import { createInboxClient } from '../inbox/http.mjs';
import { evidenceAuthorization, evidencePath } from '../inbox/evidence.mjs';
import { executionIdentity } from '../inbox/protocol.mjs';
import { evidenceEndpoint, ledgerEvidenceSettings, rawCidDigest, readEvidenceBytes, readEvidenceJson } from '../ledger-evidence.mjs';
import { receiptBlockCid } from '../retrieval-attestation.mjs';
import { peerDestination } from '../peers/send.mjs';
import { myceliumAddresses, publicAddress, publicNodeSettings, workerTarget } from '../public-settings.mjs';
import { readFrozenOutcome, recoverReport } from './recover-report.mjs';

const registry = new URL('../../peers/testnet-directory.json', import.meta.url);
const evidenceFields = new Set(['rpcUrl', 'ipfsUrl', 'rpcAuthorization', 'ipfsAuthorization', 'timeoutMs', 'requestTimeoutMs', 'useHostedIpfs']);
// Only these fixed diagnostics may reach startup logs. Files and errors can contain credentials.
export class MyceliumSetupError extends Error {}

/** Called only for an explicit worker opt-in, before listening or starting either loop. */
export async function designatedWorkerSettings({ config, signer, worker, directory, evidenceFile, readerAuthorization }) {
    if (config.mode !== 'ledger' || config.batchLogging || config.chainId !== SEPOLIA_DEFAULTS.chainId ||
        config.ledgerContract?.toLowerCase() !== SEPOLIA_DEFAULTS.ledgerContract.toLowerCase() || !signer) {
        throw new MyceliumSetupError('Mycelium requires the ordinary inbox worker on the deployed Sepolia Ledger.');
    }
    let roster, routes, designated;
    try {
        roster = JSON.parse(await readFile(registry, 'utf8'));
        designated = myceliumAddresses(roster);
        routes = roster.map(peerDestination);
    } catch { throw new MyceliumSetupError('Invalid bundled Mycelium registry.'); }
    const address = signer.address.toLowerCase();
    if (!designated.some(node => node.toLowerCase() === address)) {
        throw new MyceliumSetupError('The worker signer is not designated in the bundled Mycelium registry.');
    }
    const self = routes.find(route => route.nodeAddress === address);
    if (self.origin !== inboxUrl(worker.url)) {
        throw new MyceliumSetupError('The worker inbox origin must match its designated registry entry.');
    }
    try {
        if (!isAbsolute(directory)) throw new Error();
        const info = await lstat(directory);
        if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o777) !== 0o700) throw new Error();
        await access(directory, constants.R_OK | constants.W_OK | constants.X_OK);
    } catch { throw new MyceliumSetupError('Mycelium requires an absolute, writable, worker-owned mode-0700 journal directory.'); }
    const { settings } = await readMyceliumEvidence(evidenceFile, config, worker, readerAuthorization);
    return { roster, settings };
}

export async function prepareMyceliumWorker(options) {
    const { signer, directory } = options, { roster, settings } = await designatedWorkerSettings(options);
    // No worker token, transaction signer or writer endpoint credentials go to the observer.
    const messageSigner = Object.freeze({ address: signer.address, signMessage: value => signer.signMessage(value) });
    const { runMyceliumDays } = await import('./days.mjs');
    const localQueue = workerTarget(options.worker);
    return signal => runMyceliumDays({ directory, roster, localQueue, signer: messageSigner, settings, signal });
}

async function readMyceliumEvidence(evidenceFile, { chainId, ledgerContract }, worker, readerAuthorization) {
    try {
        if (!isAbsolute(evidenceFile)) throw new Error();
        const info = await lstat(evidenceFile);
        if (!info.isFile() || info.uid !== process.getuid() || (info.mode & 0o077)) throw new Error();
        const input = await readEvidenceJson(evidenceFile);
        if (!input || typeof input.rpcUrl !== 'string' ||
            (input.ipfsUrl !== undefined && typeof input.ipfsUrl !== 'string') ||
            Object.keys(input).some(key => !evidenceFields.has(key))) throw new Error();
        const { useHostedIpfs, ...readers } = input;
        if (useHostedIpfs !== undefined && typeof useHostedIpfs !== 'boolean') throw new Error();
        const settings = { ...readers, chainId, ledgerContract };
        // Migrate the original unauthenticated loopback proxy on upgrade.
        // A custom path, HTTPS or explicit authorization selects a private override.
        const url = input.ipfsUrl === undefined ? undefined : new URL(evidenceEndpoint(input.ipfsUrl, undefined, true).url);
        const automatic = (!url || (url.protocol === 'http:' && url.pathname === '/')) && input.ipfsAuthorization === undefined;
        const hosted = useHostedIpfs ?? automatic;
        if (hosted) {
            if (!automatic || !readerAuthorization) throw new Error();
            settings.ipfsUrl = inboxUrl(worker.url) + evidencePath;
            settings.ipfsAuthorization = readerAuthorization;
        }
        ledgerEvidenceSettings(settings);
        return { settings, reader: hosted ? 'hosted' : 'custom' };
    } catch { throw new MyceliumSetupError('Check the private worker-owned Mycelium evidence JSON, RPC and reader selection.'); }
}

// Exercise the same reader from the worker namespace without a signer, journal or submission.
export async function checkMyceliumEvidence([nodeFile, workerFile, secretsFile, evidenceFile, cid], signal) {
    if (!rawCidDigest(assertCanonicalCid(cid, 'cid'))) throw new Error();
    const config = publicNodeSettings(await readEvidenceJson(nodeFile));
    if (config.mode !== 'ledger') throw new Error();
    const worker = await readEvidenceJson(workerFile);
    const authorization = evidenceAuthorization((await readEvidenceJson(secretsFile)).workerToken, workerTarget(worker));
    const { settings, reader } = await readMyceliumEvidence(evidenceFile, config, worker, authorization);
    const { ipfs, requestTimeoutMs } = ledgerEvidenceSettings(settings);
    const bytes = await readEvidenceBytes(ipfs, '/api/v0/cat?arg=' + cid, undefined, signal, requestTimeoutMs);
    if (receiptBlockCid(bytes) !== cid) throw new Error();
    return { status: 'verified', reader, cid };
}

// Inspect one historical attempt. Even matching restored stores do not admit new work.
export async function checkMyceliumReport([nodeFile, workerFile, workerSecretsFile, directory, evidenceFile, sender, requestedDay], signal) {
    const node = await readEvidenceJson(nodeFile), config = publicNodeSettings(node);
    if (config.mode !== 'ledger' || node.batchLogging !== undefined) throw new MyceliumSetupError('Report inspection requires an ordinary Ledger worker configuration.');
    const execution = executionIdentity(config, publicAddress(sender));
    const { nodeAddress, chainId, ledgerContract } = execution;
    const worker = await readEvidenceJson(workerFile), target = workerTarget(worker);
    const workerToken = token((await readEvidenceJson(workerSecretsFile)).workerToken);
    const api = createInboxClient(inboxUrl(worker.url), workerToken);
    const { settings } = await readMyceliumEvidence(evidenceFile, config, worker, evidenceAuthorization(workerToken, target));
    const { openDayJournal } = await import('./journal.mjs');
    let journal;
    try {
        let local, match;
        try {
            journal = openDayJournal(directory, { sender: nodeAddress, chainId, ledgerContract }, { reportAccess: 'inspect' });
            local = journal.reportAttempt(target);
            match = await recoverReport({ api, target, execution, limits: null, local, signal });
            if (!match || match.day !== requestedDay) throw new Error();
        } catch { throw new MyceliumSetupError('Cannot match the signed report checkpoints. Check the requested UTC day, journal, original target and authenticated inbox lookup.'); }

        const { day, frozen, transactionHash } = local, { cid } = match;
        const position = await readFrozenOutcome({ frozen, transactionHash, nodeAddress, cid, settings, signal });
        if (position.error) throw new MyceliumSetupError(position.error);
        return { status: 'verified', day, transactionHash, nodeAddress, cid, ...position, inboxCompleted: match.completed };
    } finally { journal?.close(); }
}
