import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { InboxError, reject, validateJob } from './protocol.mjs';
import { openReportSlot, readReportSlot } from '../mycelium/report-slot.mjs';
import { createRejectionTally, describeRejection } from './rejections.mjs';

// Refused submissions are logged for operators, with a per-minute cap so a flood cannot fill the logs.
const rejectionLogLimit = 30;

const publishPath = '/v1/worker/report/publish';
// Base64 of 128 KiB plus bounded scope metadata.
const publishLimit = 180224;
const fields = (value, ...keys) => value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));

export function json(response, status, body) {
    response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    response.end(JSON.stringify(body));
}
export async function readBody(request, limit = 65536) {
    if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers['content-type'] ?? '')) reject(415, 'json_required');
    if (Number(request.headers['content-length']) > limit) reject(413, 'body_too_large');
    const chunks = [];
    let size = 0;
    const timeout = setTimeout(() => request.destroy(), 10000);
    try {
        for await (const chunk of request) {
            size += chunk.length;
            if (size > limit) reject(413, 'body_too_large');
            chunks.push(chunk);
        }
        try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))); }
        catch { reject(400, 'invalid_json'); }
    } finally { clearTimeout(timeout); }
}
export function createInboxServer({ config, workerToken, store, publish, log = () => {} }) {
    const credential = Buffer.from(`Bearer ${workerToken}`);
    let active = 0;
    let inspecting = false;
    // Bound even rejected signature checks without storing attacker-controlled map keys.
    let windowStart;
    let requests = 0;
    let rejectionLogs = 0;
    const turnedAway = createRejectionTally();
    const server = createServer(async (request, response) => {
        let submitted;
        if (active >= 32) { json(response, 503, { error: 'inbox_busy' }); request.resume(); return; }
        active++;
        try {
            if (request.method === 'GET' && request.url === '/healthz') {
                await store.pool.query('SELECT 1');
                json(response, 200, { status: 'ready', role: 'inbox', target: config.target });
                return;
            }
            if (request.method !== 'POST') reject(405, 'post_required');
            const worker = request.url.startsWith('/v1/worker/');
            if (worker) {
                const supplied = Buffer.from(request.headers.authorization ?? '');
                if (supplied.length !== credential.length || !timingSafeEqual(supplied, credential)) reject(401, 'worker_auth_required');
            } else {
                // Wall-clock corrections must not extend or replenish the request budget.
                const now = performance.now();
                if (windowStart === undefined || now - windowStart >= 60000) { windowStart = now; requests = 0; rejectionLogs = 0; }
                if (++requests > 240) reject(429, 'request_limit');
            }
            const body = await readBody(request, request.url === publishPath ? publishLimit : undefined);
            const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
            if (worker && !isObject(body)) reject(400, 'invalid_worker_request');
            let result;
            switch (request.url) {
                case '/v1/jobs':
                    submitted = body;
                    await validateJob(body, config);
                    result = await store.enqueue(body);
                    json(response, 202, result);
                    try { log({ event: 'job_accepted', requestId: result.requestId, status: result.status }); } catch {}
                    return;
                case '/v1/status':
                    // Recover retained jobs even after the admission text limit is lowered.
                    await validateJob(body, { ...config, maxTextBytes: 8192, checkExpiry: false });
                    result = await store.status(body); break;
                case '/v1/worker/report':
                    if (!fields(body, 'day', 'execution', 'target')) reject(400, 'invalid_worker_request');
                    if (body.target !== config.target) reject(409, 'target_mismatch');
                    result = { ...await readReportSlot(store, body.execution, body.day), writesEnabled: config.myceliumReportWrites === true }; break;
                case publishPath:
                case '/v1/worker/report/reserve':
                case '/v1/worker/report/checkpoint':
                case '/v1/worker/report/complete': {
                    if (config.myceliumReportWrites !== true) reject(403, 'report_writes_disabled');
                    const action = request.url.split('/').at(-1);
                    const payload = { publish: ['content'], reserve: ['previous', 'claimRevision'], checkpoint: ['transaction'], complete: ['result'] }[action];
                    if (!fields(body, 'target', 'execution', 'day', 'cid', ...payload) || !isObject(body.execution)) reject(400, 'invalid_worker_request');
                    const { target, execution, day, cid, transaction } = body;
                    if (target !== config.target) reject(409, 'target_mismatch');
                    const slot = openReportSlot(store, execution, day, cid);
                    if (action === 'publish') {
                        if (!publish) reject(503, 'publication_unavailable');
                        if (typeof body.content !== 'string') reject(400, 'invalid_report_content');
                        const bytes = await publish(body);
                        result = { target, day, cid, content: bytes.toString('base64') };
                    } else if (action === 'reserve') result = { target, day, cid, reserved: await slot.reserve(body.claimRevision, body.previous) };
                    else if (action === 'checkpoint') {
                        if (!fields(transaction, 'rawTransaction', 'transactionHash')) reject(400, 'invalid_report_checkpoint');
                        await slot.checkpoint({ transaction });
                        result = { target, day, cid, saved: transaction.transactionHash };
                    } else {
                        const keys = ['status', 'cid', 'transactionHash'];
                        if (body.result?.status === 'failed') keys.push('error');
                        if (!fields(body.result, ...keys)) reject(400, 'invalid_report_result');
                        await slot.complete(body.result);
                        result = { target, day, cid, completed: body.result.transactionHash, status: body.result.status };
                    }
                    break;
                }
                case '/v1/worker/inspect':
                    if (Object.keys(body).join() !== 'target') reject(400, 'invalid_worker_request');
                    if (body.target !== config.target) reject(409, 'target_mismatch');
                    if (inspecting) reject(503, 'inspection_busy');
                    inspecting = true;
                    try { result = await store.inspect(); } finally { inspecting = false; }
                    break;
                case '/v1/worker/rejections':
                    if (Object.keys(body).join() !== 'target') reject(400, 'invalid_worker_request');
                    if (body.target !== config.target) reject(409, 'target_mismatch');
                    result = turnedAway.snapshot(config.target); break;
                case '/v1/worker/claim':
                    if (!isObject(body.execution)) reject(400, 'invalid_worker_request');
                    if (body.target !== config.target) reject(409, 'target_mismatch');
                    result = { work: await store.claim(body.execution), leaseMs: config.leaseMs }; break;
                case '/v1/worker/renew': result = await store.renew(body.requestId, body.lease); break;
                case '/v1/worker/retain':
                    if (!store.retain || !body.checkpoint?.cid) reject(503, 'publication_unavailable');
                    result = await store.checkpoint(body.requestId, body.lease, body.checkpoint); break;
                case '/v1/worker/checkpoint': result = await store.checkpoint(body.requestId, body.lease, body.checkpoint); break;
                case '/v1/worker/complete': result = await store.complete(body.requestId, body.lease, body.result); break;
                case '/v1/worker/retry': result = await store.retry(body.requestId, body.lease); break;
                default: reject(404, 'not_found');
            }
            json(response, 200, result);
        } catch (error) {
            const known = error instanceof InboxError;
            if (submitted !== undefined && known && ['invalid_signed_job', 'invalid_job_expiry'].includes(error.code)) {
                const rejection = describeRejection(submitted, config.allowedSigners);
                turnedAway.record(rejection);
                if (rejectionLogs < rejectionLogLimit) {
                    rejectionLogs++;
                    try { log({ event: 'job_rejected', code: error.code, ...rejection }); } catch {}
                }
            }
            if (!response.headersSent) json(response, known ? error.status : 503, { error: known ? error.code : 'inbox_unavailable' });
        } finally { active--; request.resume(); }
    });
    server.requestTimeout = 15000;
    server.headersTimeout = 10000;
    server.maxConnections = 128;
    return server;
}

export function createInboxClient(url, workerToken, transport = globalThis.fetch) {
    return async (path, body, signal) => {
        const response = await transport(`${url}${path}`, { method: 'POST', redirect: 'error',
            headers: { 'content-type': 'application/json', ...(workerToken ? { authorization: `Bearer ${workerToken}` } : {}) },
            body: JSON.stringify(body), signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10000)]) : AbortSignal.timeout(10000) });
        let size = 0;
        const chunks = [];
        for await (const chunk of response.body ?? []) {
            size += chunk.length;
            if (size > (path === publishPath ? publishLimit : 131072)) throw new Error('Inbox response exceeds limit.');
            chunks.push(chunk);
        }
        if (!response.ok) throw new InboxError(response.status, 'inbox_request_failed');
        return JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks)));
    };
}
