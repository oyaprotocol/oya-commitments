import { isMain } from '../is-main.mjs';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { parseConfig } from '../config.mjs';
import { loadSecrets } from '../secrets.mjs';
import { createLocalSigner } from '../signer.mjs';
import { readJson, inboxUrl, positive, token } from './config.mjs';
import { executionIdentity, isAddressTarget, validId } from './protocol.mjs';
import { workerTarget } from '../public-settings.mjs';
import { observeMycelium } from '../mycelium/runtime-error.mjs';
import { workerHealthy } from '../health.mjs';
import { createInboxClient, json } from './http.mjs';
import { evidenceAuthorization } from './evidence.mjs';
import { processWork } from './processor.mjs';
import { parsePeers, loadPeers, publicationSigners } from '../peers/config.mjs';

// Synchronous log callbacks must not change job state or interrupt cleanup.
const safeLogger = log => record => { try { log(record); } catch {} };
class WorkerSetupError extends Error {}

export async function runOne({ api, config, target, allowedSigners, signer, fetch, signal, log = () => {}, state = {} }) {
    if (config.batchLogging) throw new Error('Batch logging is supported only by the direct runtime.');
    log = safeLogger(log);
    const claimed = await api('/v1/worker/claim', { target, execution: executionIdentity(config, signer?.address) }, signal);
    state.lastPollAt = new Date().toISOString();
    const work = claimed?.work;
    if (work === null) { state.status = 'idle'; return false; }
    if (!work || !validId(work.requestId) || work.requestId !== work.job?.requestId || !validId(work.lease) ||
        !Number.isSafeInteger(claimed.leaseMs) || claimed.leaseMs < 3000 || claimed.leaseMs > 300000) throw new Error('Invalid claim.');
    const operation = new AbortController();
    const operationSignal = AbortSignal.any([operation.signal, AbortSignal.timeout(config.operationTimeoutMs), ...(signal ? [signal] : [])]);
    const lease = { requestId: work.requestId, lease: work.lease };
    let renewal;
    let renewing = false;
    const timer = setInterval(() => {
        if (renewing) return;
        renewing = true;
        renewal = api('/v1/worker/renew', lease, operationSignal).catch(() => operation.abort())
            .finally(() => { renewing = false; });
    }, Math.floor(claimed.leaseMs / 3));
    state.status = 'processing';
    state.requestId = work.requestId;
    log({ event: 'job_claimed', requestId: work.requestId, attempt: work.attempts });
    try {
        const result = await processWork({ work, config, target, allowedSigners, signer, fetch, signal: operationSignal, log,
            refreshPublication: true,
            save: checkpoint => api(checkpoint.cid ? '/v1/worker/retain' : '/v1/worker/checkpoint', { ...lease, checkpoint }, operationSignal) });
        clearInterval(timer);
        await renewal;
        operationSignal.throwIfAborted();
        await api('/v1/worker/complete', { ...lease, result }, operationSignal);
        state.completed = (state.completed ?? 0) + 1;
        state.lastResult = result;
        state.status = 'idle';
        log({ event: 'job_result', requestId: work.requestId, ...result });
    } catch {
        clearInterval(timer);
        await renewal;
        state.status = 'retrying';
        // The database may already contain a checkpoint whose HTTP acknowledgement was lost.
        // Always let it decide whether this job can fail or must await transaction reconciliation.
        let result;
        try { result = await api('/v1/worker/retry', lease); } catch {}
        log({ event: 'job_retry', requestId: work.requestId, error: result?.error ?? 'lease_or_connection_lost' });
    } finally {
        clearInterval(timer);
        operation.abort();
        await renewal;
        delete state.requestId;
    }
    return true;
}

export async function runWorker(options) {
    if (options.config.batchLogging) throw new Error('Batch logging is supported only by the direct runtime.');
    const { signal, state = {}, log: logger = () => {}, pollIntervalMs = 5000 } = options;
    const log = safeLogger(logger);
    let lastIdleLog = 0;
    log({ event: 'worker_started', target: options.target, mode: options.config.mode });
    while (!signal?.aborted) {
        try {
            const didWork = await runOne({ ...options, state, log });
            if (didWork) continue;
            if (Date.now() - lastIdleLog >= 60000) {
                log({ event: 'worker_idle', target: options.target, completed: state.completed ?? 0 });
                lastIdleLog = Date.now();
            }
        } catch {
            state.status = 'inbox_unavailable';
            log({ event: 'inbox_unavailable', message: 'Retrying inbox connection; check service, token and execution identity.' });
        }
        try { await delay(pollIntervalMs, undefined, { signal }); } catch {}
    }
    state.status = 'stopped';
    log({ event: 'worker_stopped' });
}

export function createWorkerHealthServer({ config, signer, target, state, signal }) {
    const identity = executionIdentity(config, signer?.address);
    return createServer((request, response) => {
        if (request.method !== 'GET' || request.url !== '/healthz') { json(response, 404, { error: 'not_found' }); return; }
        const current = signal?.aborted ? { ...state, status: 'shutting_down' } : state;
        json(response, workerHealthy(current, config) ? 200 : 503,
            { ...current, role: 'worker', target, ...identity });
    });
}

async function main() {
    const args = process.argv.slice(2);
    const evidenceCheck = args[0] === '--check-mycelium-evidence';
    if (evidenceCheck || args[0] === '--check-mycelium-report') {
        if (evidenceCheck && args.length !== 6) throw new WorkerSetupError('Usage: worker --check-mycelium-evidence NODE_JSON WORKER_JSON WORKER_SECRETS_JSON EVIDENCE_JSON CID');
        if (!evidenceCheck && args.length !== 8) throw new WorkerSetupError('Usage: worker --check-mycelium-report NODE_JSON WORKER_JSON WORKER_SECRETS_JSON JOURNAL_DIRECTORY EVIDENCE_JSON SENDER DAY');
        const { checkMyceliumReport, checkMyceliumEvidence, MyceliumSetupError } = await import('../mycelium/worker.mjs');
        const inspect = evidenceCheck ? checkMyceliumEvidence : checkMyceliumReport;
        const controller = new AbortController(), stop = () => controller.abort();
        process.on('SIGINT', stop);
        process.on('SIGTERM', stop);
        try { console.log(JSON.stringify(await inspect(args.slice(1), controller.signal))); }
        catch (error) {
            if (evidenceCheck) throw new WorkerSetupError('Mycelium evidence read failed. Check the reader, credential and expected raw CID.');
            throw new WorkerSetupError(error instanceof MyceliumSetupError ? error.message : 'Cannot inspect the Mycelium report. Check the public identity, configuration and worker credential.');
        } finally {
            process.off('SIGINT', stop);
            process.off('SIGTERM', stop);
        }
        return;
    }
    const [nodeFile, nodeSecretsFile, workerFile, workerSecretsFile, ...extra] = args;
    if (!workerSecretsFile || (extra.length && (extra.length !== 3 || extra[0] !== '--mycelium-days'))) {
        throw new WorkerSetupError('Usage: worker NODE_JSON NODE_SECRETS WORKER_JSON WORKER_SECRETS_JSON [--mycelium-days JOURNAL_DIRECTORY EVIDENCE_JSON]');
    }
    const secrets = await loadSecrets(nodeSecretsFile);
    const input = await readJson(nodeFile);
    const config = parseConfig(input, { env: secrets });
    if (config.batchLogging) throw new WorkerSetupError('Batch logging is supported only by the direct runtime, not the inbox worker.');
    const worker = await readJson(workerFile);
    const target = workerTarget(worker);
    const peers = await loadPeers({ peers: parsePeers(worker.peers) }, workerFile);
    const allowedSigners = publicationSigners(input.allowedSigners, peers);
    const workerToken = token((await readJson(workerSecretsFile)).workerToken);
    const api = createInboxClient(inboxUrl(worker.url), workerToken);
    const pollIntervalMs = positive(worker.pollIntervalMs, 5000, 60000);
    if (pollIntervalMs < 1000) throw new Error('Polling interval must be at least one second.');
    const signer = config.mode === 'ledger' ? createLocalSigner(secrets.OYA_NODE_PRIVATE_KEY) : undefined;
    if (signer && isAddressTarget(target) && target !== signer.address.toLowerCase()) {
        throw new WorkerSetupError('An address-shaped Ledger queue must match the worker signer.');
    }
    let runDays;
    if (extra.length) {
        const { prepareMyceliumWorker, MyceliumSetupError } = await import('../mycelium/worker.mjs');
        try { runDays = await prepareMyceliumWorker({ config, worker, signer, directory: extra[1], evidenceFile: extra[2],
            readerAuthorization: evidenceAuthorization(workerToken, target) }); }
        catch (error) {
            throw new WorkerSetupError(error instanceof MyceliumSetupError ? error.message : 'Cannot load the Mycelium day check. Check the worker image and opt-in settings.');
        }
    }
    const controller = new AbortController();
    const state = { status: 'starting', target, mode: config.mode, completed: 0 };
    const server = createWorkerHealthServer({ config, signer, target, state, signal: controller.signal });
    await new Promise((resolveListening, reject) => { server.once('error', reject); server.listen(config.port, config.host, resolveListening); });
    const stop = () => controller.abort();
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    const log = safeLogger(record => console.log(JSON.stringify(record)));
    const observation = runDays && observeMycelium(runDays, controller.signal, state, log);
    try { await runWorker({ api, config, target, allowedSigners, signer, signal: controller.signal,
        pollIntervalMs, state, log }); }
    finally {
        controller.abort();
        await observation;
        await new Promise(resolveClosed => server.close(resolveClosed));
        process.off('SIGINT', stop);
        process.off('SIGTERM', stop);
    }
}
if (await isMain(import.meta)) {
    main().catch(error => { console.error(error instanceof WorkerSetupError ? error.message : 'Worker startup failed. Check node and inbox configuration and secrets.'); process.exitCode = 1; });
}
