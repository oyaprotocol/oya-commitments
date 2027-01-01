import { assertCanonicalCid } from '@oyaprotocol/utils';
import { createHash } from 'node:crypto';
import { checkSavedContent, ledgerEvidenceSettings, verifyLedgerSnapshot } from '../ledger-evidence.mjs';
import { saveContent } from '../verify-ledger.mjs';
import { open } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { nodeSendSettings, prepareOutbox } from './local.mjs';
import { getAddress, Wallet } from 'ethers';
import { readBounded } from './config.mjs';
import { inboxUrl } from '../inbox/config.mjs';
import { isMyceliumNode } from '../public-settings.mjs';
import { createInboxClient } from '../inbox/http.mjs';
import { InboxError, signJob, targetName, validateJob } from '../inbox/protocol.mjs';

export class PeerSendError extends Error {
    constructor(code) { super(code); this.name = 'PeerSendError'; this.code = code; }
}
const fail = code => { throw new PeerSendError(code); };
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const keys = (value, expected) => object(value) && Object.keys(value).sort().join() === expected;

function address(value) {
    if (typeof value !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(value)) throw new Error();
    const result = getAddress(value).toLowerCase();
    if (/^0x0{40}$/.test(result)) throw new Error();
    return result;
}

export function peerDestination(record) {
    if (!object(record) || typeof record.url !== 'string' || record.url.length > 4096 ||
        !/^https?:\/\/[^/\s?#@\\]+\/v1\/jobs$/.test(record.url)) throw new Error();
    const url = new URL(record.url);
    if (url.pathname !== '/v1/jobs' || url.username || url.password || url.search || url.hash) throw new Error();
    return { nodeAddress: address(record.nodeAddress), origin: inboxUrl(url.origin) };
}

async function selectDestination(registryFile, nodeAddress) {
    const selected = address(nodeAddress);
    const records = JSON.parse(await readBounded(registryFile, 1048576));
    if (!Array.isArray(records) || records.length > 1000) throw new Error();
    // Validate every address before selection; duplicate selected addresses are ambiguous even if identical.
    const matches = records.filter(record => {
        if (!object(record) || !['nodeAddress', 'url'].every(key =>
            typeof record[key] === 'string' && record[key].length > 0 && record[key].length <= 4096)) throw new Error();
        isMyceliumNode(record);
        return address(record.nodeAddress) === selected;
    });
    if (matches.length !== 1) throw new Error();
    return peerDestination(matches[0]);
}

function messageText(text) {
    if (typeof text !== 'string' || !/^[\x01-\x7f]+$/.test(text) || Buffer.byteLength(text) > 8192) throw new Error();
    return text;
}

async function validateSaved(saved, checkExpiry) {
    if (!keys(saved, 'destination,job,version') || ![1, 2].includes(saved.version) ||
        !keys(saved.destination, 'nodeAddress,origin,target')) throw new Error();
    const pinned = saved.destination;
    const checked = peerDestination({ nodeAddress: pinned.nodeAddress, url: `${pinned.origin}/v1/jobs` });
    // A v1 queue name can itself look like an address. Only v2 requires address routing.
    const target = targetName(pinned.target);
    if (checked.origin !== pinned.origin || checked.nodeAddress !== pinned.nodeAddress ||
        (saved.version === 2 && target !== checked.nodeAddress)) throw new Error();
    messageText(saved.job?.message?.text);
    await validateJob(saved.job, { target, allowedSigners: [saved.job.message.signer], checkExpiry: false });
    if (checkExpiry && saved.job.expiresAt <= Date.now()) fail('job_expired');
    if (checkExpiry && saved.job.expiresAt > Date.now() + 7 * 86400_000) throw new Error();
    return saved;
}

export async function loadSaved(file, checkExpiry = false) {
    try { return await validateSaved(JSON.parse(await readBounded(file, 65536)), checkExpiry); }
    catch (error) {
        if (error instanceof PeerSendError) throw error;
        fail('invalid_saved_job');
    }
}

async function saveNew(file, saved) {
    // Leave partial output on failure. Never overwrite, unlink, or silently replace evidence.
    const handle = await open(file, 'wx', 0o600);
    try { await handle.writeFile(JSON.stringify(saved, null, 2) + '\n'); await handle.sync(); }
    finally { await handle.close(); }
    const parent = await open(dirname(resolve(file)), 'r');
    try { await parent.sync(); } finally { await parent.close(); }
}

async function request(saved, operation, transport = globalThis.fetch, { signal, check, evidence = false } = {}) {
    const { job, destination: pinned } = saved;
    const base = { operation, saved: true, requestId: job.requestId, expiresAt: job.expiresAt,
        nodeAddress: pinned.nodeAddress, target: pinned.target, admission: 'unknown', execution: 'unknown' };
    try {
        signal?.throwIfAborted();
        const result = await createInboxClient(pinned.origin, undefined, (...args) => {
            // Check after request serialization, immediately before the external effect.
            check?.();
            signal?.throwIfAborted();
            return transport(...args);
        })(
            operation === 'status' ? '/v1/status' : '/v1/jobs', job, signal);
        if (!object(result) || result.requestId !== job.requestId ||
            !['queued', 'processing', 'published', 'logged', 'failed', 'expired'].includes(result.status)) throw new Error();
        const identifiers = {};
        if (evidence && operation === 'status' && result.status === 'logged') {
            identifiers.cid = assertCanonicalCid(result.cid, 'cid');
            if (typeof result.transactionHash !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(result.transactionHash)) throw new Error();
            identifiers.transactionHash = result.transactionHash.toLowerCase();
        }
        // Identifiers remain receiver claims, never proof of publication.
        return { ...base, outcome: operation === 'status' ? 'status' : 'admitted',
            admission: 'reported', execution: result.status, ...identifiers };
    } catch (error) {
        if (error instanceof InboxError && Number.isInteger(error.status) && error.status >= 400 && error.status <= 599) {
            return { ...base, outcome: 'http_error', httpStatus: error.status };
        }
        return { ...base, outcome: operation === 'status' ? 'status_unknown' : 'delivery_unknown' };
    }
}

async function prepareJob({ registryFile, nodeAddress, textFile, key }, { signal, check } = {}) {
    const pinned = await selectDestination(registryFile, nodeAddress);
    signal?.throwIfAborted();
    const text = messageText(await readBounded(textFile, 8192));
    signal?.throwIfAborted();
    if (typeof key !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(key)) throw new Error();
    return signPeerJob(pinned, text, new Wallet(key), { signal, check });
}

/** Prepare the ordinary envelope for an already selected route, without filesystem or network effects. */
export async function signPeerJob({ nodeAddress, origin }, text, signer, { signal, check, requestId, expiresAt } = {}) {
    const target = address(nodeAddress);
    const job = await signJob({ address: signer.address, signMessage: value => {
        // Both signatures need a synchronous gate, including after the first await.
        check?.();
        signal?.throwIfAborted();
        return signer.signMessage(value);
    } }, target, messageText(text), { requestId, expiresAt });
    return validateSaved({ version: 2, destination: { nodeAddress: target, origin, target }, job }, true);
}

export { saveNew as saveNewPeerJob };

/** The caller owns the durable first-submission decision for this saved envelope. */
export function submitSavedPeerJob(saved, { transport, signal, check } = {}) {
    return request(saved, 'send', transport, { signal, check });
}

/** Send as the selected node, retaining a discoverable recovery file before HTTP. */
export async function sendFromNode(nodeAddress, textFile, { env = process.env, transport, signal, check } = {}) {
    let settings, saved;
    try {
        signal?.throwIfAborted();
        settings = await nodeSendSettings(env);
        signal?.throwIfAborted();
        saved = await prepareJob({ ...settings, nodeAddress, textFile }, { signal, check });
    } catch { fail('invalid_node_settings_or_input'); }
    const savedFile = join(settings.directory, 'peer-outbox', `${saved.job.requestId}.json`);
    try {
        await prepareOutbox(settings.directory);
        await saveNew(savedFile, saved);
    } catch {
        const error = new PeerSendError('save_failed');
        error.savedFile = savedFile; // May be partial or absent. Preserve it for inspection.
        throw error;
    }
    return { ...await request(saved, 'send', transport, { signal, check }), savedFile };
}

/** Sign, durably save, then submit once. The installed registry is never fetched implicitly. */
export async function sendToPeer({ registryFile, nodeAddress, keyFile, textFile, outputFile }, { transport } = {}) {
    let saved;
    try {
        const key = (await readBounded(keyFile, 256)).trim();
        saved = await prepareJob({ registryFile, nodeAddress, textFile, key });
    } catch { fail('invalid_input'); }
    try { await saveNew(outputFile, saved); }
    catch { fail('save_failed'); }
    return submitSavedPeerJob(saved, { transport });
}

/** Reuse the original destination, signatures, ID and deadline without loading a key. */
export async function retryPeerJob(savedFile, { transport } = {}) {
    return request(await loadSaved(savedFile, true), 'retry', transport);
}

/** Check a reported event against the original message in publishSignedMessage's field order. */
async function peerSnapshot(saved, { transactionHash, cid }, settings, signal, returnContent) {
    const { text, signer, signature } = saved.job.message;
    const contentSha256 = createHash('sha256').update(JSON.stringify({ text, signer, signature })).digest('hex');
    const { report, content } = await verifyLedgerSnapshot({
        transactionHash, cid, nodeAddress: saved.destination.nodeAddress, contentSha256,
    }, settings, { signal, returnContent });
    // An expected byte digest alone cannot bind a non-raw CID to the retrieved bytes.
    if (report.status === 'verified' && report.checks.cidBinding !== 'verified') {
        return { report: { ...report, status: 'partial', reason: 'content_integrity_unsupported' } };
    }
    return { report, content };
}

export async function verifyPeerPublication(saved, reported, settings, signal) {
    return (await peerSnapshot(saved, reported, settings, signal, false)).report;
}

async function saveBackup(directory, cid, content) {
    try {
        await saveContent(directory, cid, content);
        return 'saved';
    } catch (error) {
        // An earlier attempt may have linked the file before reporting its result.
        if (error.code === 'EEXIST' && (await checkSavedContent(cid, directory)).status === 'verified') {
            return 'already_saved';
        }
        return 'save_failed';
    }
}

/** Observe one saved job, without a new signature or submission. */
export async function loggedPeerJobStatus(savedFile, settings, { signal, checkSaved, check, transport, saveDirectory } = {}) {
    const saving = saveDirectory !== undefined;
    if (saving && (typeof saveDirectory !== 'string' || !saveDirectory)) fail('invalid_input');
    let config;
    try { config = structuredClone(settings); ledgerEvidenceSettings(config); }
    catch { fail('invalid_evidence_settings'); }
    const saved = await loadSaved(savedFile);
    // A scheduled caller can bind the saved destination and text before showing its signed job to that peer.
    checkSaved?.(saved);
    const reported = await request(saved, 'status', transport, { evidence: true, signal, check });
    const result = { reported, evidence: { status: 'not_checked' } };
    if (saving) result.backup = 'not_attempted';
    if (reported.execution !== 'logged') return result;
    check?.();
    signal?.throwIfAborted();
    const { report, content } = await peerSnapshot(saved, reported, config, signal, saving);
    result.evidence = report;
    if (saving && report.status === 'verified') result.backup = await saveBackup(saveDirectory, report.cid, content);
    return result;
}

/** Query retained jobs, including expired ones, without loading a key. */
export async function peerJobStatus(savedFile, { transport, signal, check, evidence = false } = {}) {
    return request(await loadSaved(savedFile, false), 'status', transport, { signal, check, evidence });
}
