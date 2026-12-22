const reasons = new Set([
    'saved_job_mismatch', 'frozen_report_mismatch', 'clock_before_start', 'checkpoint_damaged',
    'identity_mismatch', 'journal_conflict', 'journal_permissions',
]);

export class MyceliumRuntimeError extends Error {
    constructor(code, message) {
        super(message);
        if (!reasons.has(code)) throw new TypeError('Unknown Mycelium diagnostic.');
        this.code = code;
    }
}

// Never publish an exception message, cause, or arbitrary library error code.
export function runtimeReason(error) {
    if (!(error instanceof MyceliumRuntimeError)) return;
    const code = error.code;
    if (reasons.has(code)) return code;
}

export async function observeMycelium(runDays, signal, state, log) {
    state.mycelium = 'running';
    log({ event: 'mycelium_started' });
    let reason;
    try { await runDays(signal); } catch (error) { reason = runtimeReason(error); }
    state.mycelium = signal.aborted ? 'stopped' : 'interrupted';
    const record = { event: 'mycelium_' + state.mycelium };
    if (!signal.aborted && reason) {
        state.myceliumReason = reason;
        record.reason = reason;
    }
    log(record);
}
