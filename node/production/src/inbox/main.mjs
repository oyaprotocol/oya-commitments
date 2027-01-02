import { isMain } from '../is-main.mjs';
import { loadPeers, publicationSigners } from '../peers/config.mjs';
import { readJson, parseInboxConfig, databaseOptions, token } from './config.mjs';
import { retainPublication, retainReport } from './publication-store.mjs';
import { InboxStore } from './store.mjs';
import { createInboxServer } from './http.mjs';
import { createEvidenceReader } from './evidence.mjs';
import { myceliumAddresses } from '../public-settings.mjs';
import { SEPOLIA_DEFAULTS } from '../defaults.mjs';

export async function hostedEvidenceEnabled(config, hosted) {
    const { execution } = config;
    if (!hosted || execution.mode !== 'ledger') return false;
    if (config.myceliumEvidence !== undefined) return config.myceliumEvidence;
    if (execution.chainId !== SEPOLIA_DEFAULTS.chainId ||
        execution.ledgerContract !== SEPOLIA_DEFAULTS.ledgerContract.toLowerCase()) return false;
    const roster = await readJson(new URL('../../peers/testnet-directory.json', import.meta.url));
    return myceliumAddresses(roster).some(address => address.toLowerCase() === execution.nodeAddress);
}

export async function main(args = process.argv.slice(2)) {
    const [configFile, secretsFile, command] = args;
    if (!configFile || !secretsFile || (command && command !== 'prune') || args.length > 3) throw new Error('Usage: inbox CONFIG_JSON SECRETS_JSON [prune]');
    const config = parseInboxConfig(await readJson(configFile));
    config.allowedSigners = publicationSigners(config.allowedSigners, await loadPeers(config, configFile));
    const secrets = await readJson(secretsFile);
    const workerToken = token(secrets.workerToken);
    const hosted = process.env.OYA_HOSTED_PUBLICATION === '1';
    const readEvidence = await hostedEvidenceEnabled(config, hosted) ? createEvidenceReader(workerToken, config.target) : undefined;
    const store = new InboxStore(await databaseOptions(config, secrets), config,
        hosted ? retainPublication : undefined);
    try { await store.initialize(); } catch (error) { await store.close(); throw error; }
    if (command === 'prune') {
        try { console.log(JSON.stringify(await store.prune())); } finally { await store.close(); }
        return;
    }
    const log = record => { try { console.log(JSON.stringify(record)); } catch {} };
    const server = createInboxServer({ config, workerToken, store, log, readEvidence, publish: store.retain ? retainReport : undefined });
    try {
        await new Promise((resolveListening, reject) => {
            server.once('error', reject);
            server.listen(config.port, config.host, resolveListening);
        });
    } catch (error) { await store.close(); throw error; }
    log({ event: 'inbox_listening', target: config.target, port: config.port });
    let stopping = false;
    const stop = () => {
        if (stopping) return;
        stopping = true;
        server.close(() => { store.close().catch(() => { process.exitCode = 1; }); });
        server.closeIdleConnections();
    };
    process.on('SIGTERM', stop);
    process.on('SIGINT', stop);
}
if (await isMain(import.meta)) {
    main().catch(() => { console.error('Inbox startup failed. Check configuration, secrets and PostgreSQL availability.'); process.exitCode = 1; });
}
