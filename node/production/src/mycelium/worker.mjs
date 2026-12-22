import { constants } from 'node:fs';
import { access, lstat, readFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { SEPOLIA_DEFAULTS } from '../defaults.mjs';
import { inboxUrl } from '../inbox/config.mjs';
import { ledgerEvidenceSettings, readEvidenceJson } from '../ledger-evidence.mjs';
import { peerDestination } from '../peers/send.mjs';
import { myceliumAddresses } from '../public-settings.mjs';

const registry = new URL('../../peers/testnet-directory.json', import.meta.url);
const evidenceFields = new Set(['rpcUrl', 'ipfsUrl', 'rpcAuthorization', 'ipfsAuthorization', 'timeoutMs', 'requestTimeoutMs']);
// Only these fixed diagnostics may reach startup logs. Files and errors can contain credentials.
export class MyceliumSetupError extends Error {}

/** Called only for an explicit worker opt-in, before listening or starting either loop. */
export async function prepareMyceliumWorker({ config, signer, worker, directory, evidenceFile }) {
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
    if (self.target !== worker.target || self.origin !== inboxUrl(worker.url)) {
        throw new MyceliumSetupError('The worker inbox origin and target must match its designated registry entry.');
    }
    try {
        if (!isAbsolute(directory)) throw new Error();
        const info = await lstat(directory);
        if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o777) !== 0o700) throw new Error();
        await access(directory, constants.R_OK | constants.W_OK | constants.X_OK);
    } catch { throw new MyceliumSetupError('Mycelium requires an absolute, writable, worker-owned mode-0700 journal directory.'); }
    let settings;
    try {
        if (!isAbsolute(evidenceFile)) throw new Error();
        const info = await lstat(evidenceFile);
        if (!info.isFile() || info.uid !== process.getuid() || (info.mode & 0o077)) throw new Error();
        const input = await readEvidenceJson(evidenceFile);
        if (!input || typeof input.rpcUrl !== 'string' || typeof input.ipfsUrl !== 'string' ||
            Object.keys(input).some(key => !evidenceFields.has(key))) throw new Error();
        settings = { ...input, chainId: config.chainId, ledgerContract: config.ledgerContract };
        ledgerEvidenceSettings(settings);
    } catch { throw new MyceliumSetupError('Check the private worker-owned Mycelium evidence JSON. Use explicit HTTPS or loopback RPC and Kubo endpoints.'); }
    // No worker token, transaction signer or writer endpoint credentials go to the observer.
    const messageSigner = Object.freeze({ address: signer.address, signMessage: value => signer.signMessage(value) });
    const { runMyceliumDays } = await import('./days.mjs');
    return signal => runMyceliumDays({ directory, roster, signer: messageSigner, settings, signal });
}
