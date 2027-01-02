// Private, one-cycle entry. Only a supervisor with independent, exclusive signer history may supply spend().
import { randomUUID } from 'node:crypto';
import { inboxUrl, token } from '../inbox/config.mjs';
import { evidenceAuthorization } from '../inbox/evidence.mjs';
import { createInboxClient } from '../inbox/http.mjs';
import { validateInspection } from '../inbox/inspection.mjs';
import { digest, executionIdentity, validId } from '../inbox/protocol.mjs';
import { workerTarget } from '../public-settings.mjs';
import { openDayJournal } from './journal.mjs';
import { recoverReport } from './recover-report.mjs';
import { logFrozenReport } from './report-writer.mjs';
import { designatedWorkerSettings } from './worker.mjs';

const stop = () => { throw new Error('Mycelium session stopped. Reconcile before another start.'); };

export async function runReportSession({ config, worker, workerToken, directory, evidenceFile, day, signer, spend, signal }) {
    if (typeof spend !== 'function') stop();
    const bounded = AbortSignal.timeout(120000);
    signal = signal ? AbortSignal.any([signal, bounded]) : bounded;
    const origin = inboxUrl(worker.url), target = workerTarget(worker);
    const { settings } = await designatedWorkerSettings({ config, worker, signer, directory, evidenceFile,
        readerAuthorization: evidenceAuthorization(workerToken, target) });
    const api = createInboxClient(origin, token(workerToken));
    const execution = executionIdentity(config, signer.address), { nodeAddress, chainId, ledgerContract } = execution;
    const journal = openDayJournal(directory, { sender: nodeAddress, chainId, ledgerContract }, { reportAccess: 'publish' });
    try {
        const { cid, local } = journal.freshReport(day, execution, target);
        const { previous, claimRevision } = await recoverReport({ api, target, execution, local, limits: config.limits, signal, requireWrites: true, beforeDay: day });
        const { head } = validateInspection(await api('/v1/worker/inspect', { target }, signal), target);
        if (head && (head.status !== 'queued' || head.attempts !== 0 || head.checkpoint !== 'none' ||
            head.leaseUntil !== null || head.leaseState !== 'available' || !validId(head.requestId))) stop();
        const scope = { kind: 'mycelium-report-only-v1', execution, origin, target, day, cid,
            previous };
        // A new challenge binds the reply to this process. It is not a grant. The supervisor
        // must compare its own reconciled history and commit the spend before replying.
        const challenge = randomUUID(), binding = digest(scope);
        signal.throwIfAborted();
        const ack = await spend({ scope, challenge }, signal);
        if (!ack || Object.keys(ack).sort().join() !== 'scope,spent' || ack.spent !== challenge || ack.scope !== binding) stop();
        signal.throwIfAborted();
        const report = await logFrozenReport({ journal, day, api, target, config, settings, signer, signal, approvedRevision: claimRevision });
        if (report?.status !== 'logged') stop();
        return { day, transactionHash: report.transactionHash };
    } finally { journal.close(); }
}
