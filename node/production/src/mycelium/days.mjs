import { MyceliumRuntimeError } from './runtime-error.mjs';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { getAddress } from 'ethers';
import { digest, MAX_JOB_LIFETIME_MS, validId } from '../inbox/protocol.mjs';
import { ledgerEvidenceSettings } from '../ledger-evidence.mjs';
import { isMyceliumNode, myceliumAddresses } from '../public-settings.mjs';
import { peerDestination, saveNewPeerJob, signPeerJob, submitSavedPeerJob } from '../peers/send.mjs';
import { createMyceliumCheck } from './check.mjs';
import { openDayJournal } from './journal.mjs';

const HOUR = 3600_000, POLL = 30_000;
// Give new signals a day of clock-skew allowance beyond the observation hour.
const SIGNAL_LIFETIME = 25 * HOUR;
// Existing v1 plans pin this deadline in their signed jobs. Never migrate it on resume.
const LEGACY_SIGNAL_LIFETIME = MAX_JOB_LIFETIME_MS - 24 * HOUR;
const utcDay = ms => new Date(ms).toISOString().slice(0, 10);
const wait = (ms, signal) => delay(ms, undefined, { signal });
const terminal = new Set(['failed', 'expired', 'invalid_saved_job', 'evidence_mismatch', 'unverified']);

// Race only signing or read/network operations. All journal writes are awaited under ownership.
async function bounded(signal, fn) {
    signal.throwIfAborted();
    let onAbort;
    const aborted = new Promise((_, reject) => {
        onAbort = () => reject(signal.reason);
        signal.addEventListener('abort', onAbort, { once: true });
    });
    try { return await Promise.race([aborted, fn()]); }
    finally { signal.removeEventListener('abort', onAbort); }
}

function newPlan({ sender, chainId, ledgerContract }, roster, start) {
    const day = utcDay(start);
    if (!myceliumAddresses(roster).some(a => a.toLowerCase() === sender)) {
        throw new Error('The sender is not designated in this registry.');
    }
    // Store only public routing fields, never evidence endpoints, credentials or a signer.
    const routes = roster.map(record => {
        const { nodeAddress, origin } = peerDestination(record);
        return { nodeAddress, url: `${origin}/v1/jobs`, mycelium: isMyceliumNode(record), requestId: randomUUID() };
    });
    return { version: 1, day, sender, chainId, ledgerContract, start, cutoff: start + HOUR, interval: POLL,
        expiresAt: start + SIGNAL_LIFETIME, roster: routes };
}

async function runDay({ journal, plan, roster, signer, settings, now, sleep, transport, parent }) {
    const { day, sender, chainId, ledgerContract, start, cutoff, interval, expiresAt } = plan;
    const check = createMyceliumCheck({ day, sender, roster: plan.roster, settings });
    const slots = journal.slots(day);
    const currentRoutes = new Map(roster.map(peerDestination).map(route => [route.nodeAddress, route]));
    const designated = myceliumAddresses(roster).some(a => a.toLowerCase() === sender);
    if (plan.version !== 1 || day !== utcDay(start) || cutoff !== start + HOUR || interval !== POLL ||
        !(expiresAt === start + SIGNAL_LIFETIME || expiresAt === start + LEGACY_SIGNAL_LIFETIME) || slots.size !== check.signals.length ||
        !plan.roster.every(r => validId(r.requestId) && slots.has(r.nodeAddress))) throw new MyceliumRuntimeError('checkpoint_damaged', 'Invalid Mycelium day journal.');
    const deadline = new Error('Mycelium observation cutoff reached.');
    const revoked = new Error('Mycelium submission no longer authorized.');
    const clock = new AbortController();
    const signal = AbortSignal.any([parent, clock.signal]);
    const timer = setTimeout(() => clock.abort(deadline), Math.max(0, cutoff - now()));
    function gate() {
        parent.throwIfAborted();
        if (now() < start) throw new MyceliumRuntimeError('clock_before_start', 'Clock precedes the Mycelium day start.');
        if (now() >= cutoff) clock.abort(deadline);
        signal.throwIfAborted();
    }
    function update(node, patch) {
        const value = { ...slots.get(node), ...patch };
        journal.update(day, node, value);
        slots.set(node, value);
    }
    async function advance(expected, { requestId, target: legacyTarget }) {
        const node = expected.nodeAddress, file = journal.file(day, node);
        const state = slots.get(node);
        if (state.phase === 'done' || state.nextPollAt > now()) return;
        gate();
        // Both inbox operations disclose the signed request. Never send it to a retired or replaced route.
        const route = currentRoutes.get(node);
        // Never reinterpret a day pinned to a retired named route as a new address job.
        if (!designated || route?.origin !== expected.origin ||
            (legacyTarget !== undefined && legacyTarget !== node)) throw revoked;
        if (state.phase === 'ready') {
            const admissionGate = () => {
                gate();
                if (getAddress(signer.address).toLowerCase() !== sender) throw revoked;
            };
            admissionGate();
            if (typeof signer.signMessage !== 'function') throw new Error('Fresh Mycelium jobs require a message signer.');
            // Consume the slot before either signature. A restarted preparer must never send its file.
            update(node, { phase: 'preparing', last: 'dispatch_unconfirmed', nextPollAt: now() });
            if (!journal.claim(day, node)) {
                // An older row cannot establish whether disclosure of this saved job was authorized.
                update(node, { phase: 'done', last: 'dispatch_unconfirmed' });
                return;
            }
            const { nodeAddress, origin, text } = expected;
            const saved = await bounded(signal, () => signPeerJob({ nodeAddress, origin }, text, signer,
                { signal, check: admissionGate, requestId, expiresAt }));
            admissionGate();
            await saveNewPeerJob(file, saved);
            admissionGate();
            // This commit authorizes exactly the following POST. A lost acknowledgement is observation-only.
            update(node, { phase: 'observe', last: 'delivery_unknown', savedDigest: digest(saved), nextPollAt: now() + interval });
            let dispatched = false;
            const result = await bounded(signal, () => submitSavedPeerJob(saved, { signal, check: admissionGate,
                transport: (...args) => { dispatched = true; return (transport ?? globalThis.fetch)(...args); } }));
            gate();
            // A witnessed local refusal is not an ambiguous receiver reply. Do not disclose the job via status.
            if (!dispatched) { update(node, { phase: 'done', last: 'not_dispatched' }); return; }
            // Only explicit request rejection: invalid input/authorization, size or media type.
            // Other responses (including intermediary timeouts) may follow an accepted POST.
            if (result.outcome === 'http_error' && [400, 403, 413, 415].includes(result.httpStatus)) {
                update(node, { phase: 'done', last: 'refused' }); return;
            }
            // A jobs response (even 'logged') is never publication evidence.
            update(node, { phase: ['failed', 'expired'].includes(result.execution) ? 'done' : 'observe',
                last: result.admission === 'reported' ? result.execution : result.outcome,
                nextPollAt: now() + interval });
            return;
        }
        if (state.phase === 'preparing') {
            // No dispatch intent was committed. Even status would disclose the signed envelope.
            update(node, { phase: 'done', last: 'dispatch_unconfirmed' });
            return;
        }
        if (state.phase !== 'observe') throw new MyceliumRuntimeError('checkpoint_damaged', 'Invalid Mycelium receiver phase.');
        update(node, { nextPollAt: now() + interval });
        const result = await bounded(signal, () => check.observe(node, file, { signal, check: gate, transport,
            checkSaved(saved) {
                if (saved.job.requestId !== requestId || saved.job.expiresAt !== expiresAt ||
                    digest(saved) !== state.savedDigest) throw new MyceliumRuntimeError('saved_job_mismatch', 'Saved Mycelium request identity changed.');
            } }));
        gate(); // A late or aborted read cannot enter the report.
        update(node, { phase: result.tx || terminal.has(result.status) ? 'done' : 'observe',
            last: result.status ?? 'verified', ...(result.tx ? { tx: result.tx } : {}), nextPollAt: now() + interval });
    }
    try {
        for (;;) {
            gate();
            for (const [i, expected] of check.signals.entries()) {
                try { await advance(expected, plan.roster[i]); }
                catch (error) {
                    if (error !== revoked) throw error;
                    update(expected.nodeAddress, { phase: 'done', last: 'not_authorized' });
                }
            }
            const pending = [...slots.values()].filter(s => s.phase !== 'done');
            if (!pending.length) break;
            const next = pending.reduce((at, s) => Math.min(at, s.nextPollAt), cutoff);
            gate();
            if (next > now()) await bounded(signal, () => sleep(Math.max(0, next - now()), signal));
        }
    } catch (error) {
        parent.throwIfAborted();
        if (error !== deadline && !(clock.signal.aborted && error.name === 'AbortError')) throw error;
    } finally { clearTimeout(timer); clock.abort(); }
    parent.throwIfAborted();
    const validated = [], unconfirmed = [];
    const committed = journal.slots(day);
    for (const { nodeAddress: node } of check.signals) {
        const { phase, last, tx } = committed.get(node);
        if (phase === 'done' && last === 'verified' && tx) validated.push({ node, tx });
        else unconfirmed.push(phase === 'done' ? { node, status: last } : { node, status: 'timeout', lastStatus: last });
    }
    return JSON.stringify({ version: 1, day, sender, chainId, ledgerContract, validated, unconfirmed }) + '\n';
}

/** Run inside the opted-in node. Abort to drain and release the private installation journal. */
export async function runMyceliumDays({ directory, roster, localQueue, signer, settings, signal = new AbortController().signal,
    now = Date.now, sleep = wait, transport }) {
    signal.throwIfAborted();
    settings = structuredClone(settings);
    const { chainId, ledgerContract } = ledgerEvidenceSettings(settings);
    const identity = { sender: getAddress(signer.address).toLowerCase(), chainId, ledgerContract };
    const journal = openDayJournal(directory, identity);
    try {
        for (;;) {
            signal.throwIfAborted();
            const start = now(), today = utcDay(start);
            let run = journal.select(today);
            if (!run) {
                const plan = newPlan(identity, roster, start);
                // Local report coordination only. Peer signals still use the node address.
                if (localQueue !== undefined) plan.localQueue = localQueue;
                journal.create(plan);
                run = { plan, frozen: null };
            }
            const { plan } = run;
            if (plan.sender !== identity.sender || plan.chainId !== chainId || plan.ledgerContract !== ledgerContract) {
                throw new MyceliumRuntimeError('identity_mismatch', 'Mycelium day identity changed.');
            }
            if (run.frozen === null) {
                run.frozen = await runDay({ journal, plan, roster, signer, settings, now, sleep, transport, parent: signal });
                signal.throwIfAborted();
                journal.freeze(plan.day, run.frozen);
            }
            journal.export(plan.day, run.frozen);
            const time = now();
            if (plan.day === utcDay(time)) {
                const midnight = Date.parse(`${plan.day}T00:00:00Z`) + 86400_000;
                await bounded(signal, () => sleep(midnight - time, signal));
            }
        }
    } finally { journal.close(); }
}
