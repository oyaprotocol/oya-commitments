// Preloaded only in test viewer subprocesses. Record fetches without opening a socket.
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.env.TEST_OPERATOR_INDEX;
globalThis.fetch = async (url, { method, headers, credentials, redirect, signal } = {}) => {
    appendFileSync(join(dir, 'requests.jsonl'), JSON.stringify({ url, method, headers, credentials, redirect }) + '\n');
    const page = JSON.parse(readFileSync(join(dir, 'index.json'), 'utf8'));
    if (page === 'timeout') return new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
    return Response.json(page);
};
