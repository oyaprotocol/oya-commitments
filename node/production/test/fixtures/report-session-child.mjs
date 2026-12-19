// Installed next to the private app. Only this inherited IPC channel can request a spend or signature.
import { once } from 'node:events';
import { resolve } from 'node:path';
import { loadConfig } from './src/config.mjs';
import { readJson } from './src/inbox/config.mjs';
import { runReportSession } from './src/mycelium/session.mjs';

const lifetime = new AbortController();
process.once('disconnect', () => lifetime.abort());
async function call(op, value, signal) {
    const reply = once(process, 'message', { signal });
    process.send({ op, value });
    const [message] = await reply;
    if (!Object.hasOwn(message, 'ok')) throw new Error('No supervisor acknowledgement.');
    return message.ok;
}
try {
    const [day, address] = process.argv.slice(2);
    const result = await runReportSession({ config: await loadConfig('node.json', {}), worker: await readJson('worker.json'),
        workerToken: (await readJson('worker-secrets.json')).workerToken, directory: resolve('journal'),
        evidenceFile: resolve('evidence.json'), day, signal: lifetime.signal,
        spend: (value, signal) => call('spend', value, signal),
        signer: { address, signTransaction: (tx, signal) => call('sign', tx, signal) } });
    console.log(JSON.stringify(result));
} catch { console.error('Private session stopped.'); process.exitCode = 1; }
finally { if (process.connected) process.disconnect(); }
