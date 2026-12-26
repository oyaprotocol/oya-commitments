// Disposable worker: inbox access is HTTP only. Only the Ledger transport is relayed to the parent.
import { once } from 'node:events';
import { appendFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createInboxClient } from '../../src/inbox/http.mjs';
import { openDayJournal } from '../../src/mycelium/journal.mjs';
import { logFrozenReport } from '../../src/mycelium/report-writer.mjs';
import { createLocalSigner } from '../../src/signer.mjs';

const [{ cut, directory, day, owner, trace, url, workerToken, target, config, settings, key }] = await once(process, 'message');
const mark = line => appendFileSync(trace, line + '\n', { mode: 0o600 });
function die() { mark(cut); process.kill(process.pid, 'SIGKILL'); }
if (cut === 'inside-sqlite') {
    // Install a connection-local AFTER UPDATE trigger. Kill *inside* SQLite, before implicit COMMIT.
    const exec = DatabaseSync.prototype.exec;
    DatabaseSync.prototype.exec = function (sql) {
        DatabaseSync.prototype.exec = exec;
        this.function('kill_owner', die);
        exec.call(this, 'CREATE TEMP TRIGGER crash AFTER UPDATE OF report_attempt ON days BEGIN SELECT kill_owner(); END');
        return exec.call(this, sql);
    };
}
const journal = openDayJournal(directory, owner, { existingOnly: true });
const signer = createLocalSigner(key), record = journal.recordReportAttempt;
const api = createInboxClient(url, workerToken, async (endpoint, request) => {
    const response = await fetch(endpoint, request);
    if (cut === 'inbox-reply' && endpoint.endsWith('/report/checkpoint') && response.ok) die();
    return response;
});
journal.recordReportAttempt = (...args) => { record(...args); if (cut === 'after-sqlite') die(); };
await logFrozenReport({ day, journal, config, settings, api, target, signer: { address: signer.address, async signTransaction(...args) {
    const tx = await signer.signTransaction(...args); mark(tx.transactionHash); return tx;
} }, fetch: async (url, request) => {
    if (url.startsWith(config.ipfs.url + '/api/v0/')) return fetch(url, request);
    const reply = once(process, 'message');
    process.send(JSON.parse(request.body));
    return Response.json((await reply)[0]);
} });
throw new Error('Missed the requested crash boundary.');
