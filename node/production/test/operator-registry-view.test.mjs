import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const viewer = fileURLToPath(new URL('../scripts/operator-view.mjs', import.meta.url));
const address = `0x${'ab'.repeat(20)}`;
const entry = { nodeAddress: `0x${'AB'.repeat(20)}`, url: 'https://one.example/v1/jobs' };

for (const mode of ['ledger', 'ipfs']) {
    test(`registry view (${mode}) reads upstream only on demand, distinguishes absence from failure, and recovers`, { timeout: 12000 }, async t => {
        const dir = await mkdtemp(join(tmpdir(), 'registry-view-'));
        const profile = join(dir, 'operator.json'), preload = join(dir, 'mock.mjs'), data = join(dir, 'response'), calls = join(dir, 'calls');
        t.after(() => rm(dir, { recursive: true, force: true }));
        await writeFile(join(dir, 'node.json'), JSON.stringify(mode === 'ipfs' ? { mode } : { mode, chainId: 1, ledgerContract: address }));
        await writeFile(profile, JSON.stringify({ version: 1, role: 'direct', nodeConfig: 'node.json', healthUrl: 'http://127.0.0.1:1/healthz',
            ...(mode === 'ledger' ? { nodeAddress: address } : {}) }), { mode: 0o600 });
        await writeFile(calls, '');
        await writeFile(preload, `import { appendFile, readFile } from 'node:fs/promises';
            import { setTimeout } from 'node:timers/promises';
            globalThis.fetch = async (url, options) => {
                await appendFile(${JSON.stringify(calls)}, url+'\\n');
                if (url !== 'https://raw.githubusercontent.com/oyaprotocol/oya-commitments/main/node/production/peers/testnet-directory.json'
                    || options.redirect !== 'error' || options.headers || !options.signal) throw new Error('Unexpected fetch');
                await setTimeout(50);
                return new Response(await readFile(${JSON.stringify(data)}));
            };`);
        const child = spawn(process.execPath, ['--import', preload, viewer, '--profile', profile], { cwd: dir, stdio: ['ignore', 'pipe', 'ignore'] });
        t.after(() => child.kill());
        const [line] = await once(child.stdout, 'data');
        const root = line.toString().trim(), peers = root + 'peers';
        assert.match(await (await fetch(root)).text(), /href="\/peers"/);
        assert.equal((await fetch(peers, { method: 'POST' })).status, 405);
        assert.equal((await fetch(peers, { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
        assert.equal((await fetch(peers + '?source=other')).status, 404);
        assert.equal(await readFile(calls, 'utf8'), '');
        await writeFile(data, JSON.stringify([{ ...entry, url: entry.url + '<one & two>', extra: 'ignored-field' }]));
        const [a, b] = await Promise.all([fetch(peers), fetch(peers)]);
        assert.equal(a.status, 200);
        const html = await a.text();
        assert.equal(b.status, 200);
        assert.match(await b.text(), /&lt;one &amp; two&gt;/);
        assert.equal((await readFile(calls, 'utf8')).trim().split('\n').length, 1);
        assert.match(html, /&lt;one &amp; two&gt;/);
        assert.match(html, /https:\/\/one\.example\/v1\/jobs/);
        assert.doesNotMatch(html, /href="https:|ignored-field|Inbox target|undefined|<one & two>|http-equiv="refresh"/);
        assert.match(html, mode === 'ledger' ? /The selected address is listed/ : /No node address selected/);
        await writeFile(data, 'invalid-sentinel');
        const error = await fetch(peers);
        assert.equal(error.status, 503);
        assert.match(await error.text(), /^Testnet registry unavailable\. Reload to retry\.$/);
        await writeFile(data, '[]');
        const empty = await fetch(peers);
        assert.equal(empty.status, 200);
        const page = await empty.text();
        assert.match(page, /No entries in the testnet registry/);
        if (mode === 'ledger') assert.match(page, /The selected address is not listed/);
    });
}
