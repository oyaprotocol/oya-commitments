import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { myceliumAddresses } from '../src/public-settings.mjs';

const cli = fileURLToPath(new URL('../scripts/peer-directory.mjs', import.meta.url));
const official = new URL('../peers/testnet-directory.json', import.meta.url);
// Fixed synthetic records, independent of future edits to the official roster.
const nodes = [{ nodeAddress: '0x1111111111111111111111111111111111111111',
    url: 'https://node.example/v1/jobs' }];
function fixture(t) {
    const dir = mkdtempSync(join(tmpdir(), 'oya-registry-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const guard = join(dir, 'fetch.mjs');
    const mock = body => writeFileSync(guard, body);
    mock('globalThis.fetch = () => { throw new Error("Unexpected network access"); };');
    const run = (...args) => spawnSync(process.execPath, ['--import', guard, cli, ...args], {
        cwd: dir, encoding: 'utf8', timeout: 5000,
    });
    return { dir, mock, run };
}

test('default loads the bundled registry from any working directory without networking', t => {
    const f = fixture(t), result = f.run();
    assert.equal(result.status, 0, result.stderr);
    const records = JSON.parse(result.stdout);
    assert.deepEqual(records, JSON.parse(readFileSync(official, 'utf8')));
    assert.ok(records.every(record => !Object.hasOwn(record, 'target')));
    assert.equal(result.stderr, '');
    const link = join(f.dir, 'peer-list.mjs');
    symlinkSync(cli, link);
    const linked = spawnSync(process.execPath, [link], { cwd: f.dir, encoding: 'utf8', timeout: 5000 });
    assert.equal(linked.status, 0, linked.stderr);
    assert.equal(linked.stdout, result.stdout);
});

test('local list preserves records and recovers from malformed or missing files', t => {
    const f = fixture(t), path = join(f.dir, 'registry.json');
    const unicodeNodes = [{ ...nodes[0], url: 'https://café.example/v1/jobs' }];
    assert.equal(f.run('list', path).status, 1);
    for (const invalid of ['private-marker', '{}', '[null]', '[{}]', JSON.stringify([{ ...nodes[0], mycelium: 'true' }]), '[{"nodeAddress":1}]', '\uFEFF[]',
        Buffer.from(JSON.stringify(unicodeNodes), 'latin1'),
        ...[undefined, '', null, 1].map(url => JSON.stringify([{ ...nodes[0], url }]))]) {
        writeFileSync(path, invalid);
        const result = f.run('list', path);
        assert.equal(result.status, 1);
        assert.equal(result.stdout, '');
        assert.ok(!result.stderr.includes('private-marker'));
        assert.deepEqual(readFileSync(path), Buffer.from(invalid));
    }
    writeFileSync(path, JSON.stringify([{ ...nodes[0], target: 'old-queue' }]));
    assert.deepEqual(JSON.parse(f.run('list', path).stdout), nodes);
    for (const records of [[], nodes, unicodeNodes, [...nodes, { ...nodes[0], mycelium: true }]]) {
        writeFileSync(path, JSON.stringify(records));
        const result = f.run('list', path);
        assert.equal(result.status, 0, result.stderr);
        assert.deepEqual(JSON.parse(result.stdout), records);
    }
});

test('mycelium reads only the bundled registry from any working directory', t => {
    const f = fixture(t);
    writeFileSync(join(f.dir, 'testnet-directory.json'), 'invalid');
    const result = f.run('mycelium');
    assert.equal(result.status, 0, result.stderr);
    const records = JSON.parse(readFileSync(official, 'utf8'));
    assert.deepEqual(JSON.parse(result.stdout), records.filter(n => n.mycelium === true).map(n => n.nodeAddress));
});

test('Mycelium selection validates the whole roster and preserves designated addresses in order', () => {
    const entries = [undefined, false, true, true].map((marker, i) => ({ ...nodes[0],
        nodeAddress: '0x' + 'aBcD'[i].repeat(40), ...(marker === undefined ? {} : { mycelium: marker }) }));
    assert.deepEqual(myceliumAddresses(entries), entries.slice(2).map(n => n.nodeAddress));
    assert.deepEqual(myceliumAddresses(entries.slice(0, 2)), []);
    for (const marker of ['true', 1, null]) {
        assert.throws(() => myceliumAddresses([{ ...nodes[0], mycelium: marker }]), /boolean/);
    }
    assert.throws(() => myceliumAddresses([...entries, { ...entries[3],
        nodeAddress: entries[3].nodeAddress.toLowerCase(), mycelium: false }]), /Ambiguous/);
    assert.throws(() => myceliumAddresses([...entries, { ...nodes[0], nodeAddress: 'invalid' }]), /address/);
});

test('local list accepts large registry files and rejects non-regular files', t => {
    const f = fixture(t), path = join(f.dir, 'roster.json');
    const records = Array.from({ length: 1001 }, (_, i) => ({ ...nodes[0],
        nodeAddress: '0x' + (i + 1).toString(16).padStart(40, '0') }));
    writeFileSync(path, JSON.stringify(records) + ' '.repeat(1048576));
    const result = f.run('list', path);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), records);
    const directory = f.run('list', f.dir);
    assert.equal(directory.status, 1);
    assert.equal(directory.stdout, '');
});

test('fetch uses only official upstream with a deadline and rejects redirects', t => {
    const f = fixture(t);
    f.mock(`import assert from 'node:assert/strict';
        AbortSignal.timeout = ms => { assert.equal(ms, 10_000); return new AbortController().signal; };
        globalThis.fetch = async (url, options) => {
            assert.equal(url, 'https://raw.githubusercontent.com/oyaprotocol/oya-commitments/main/node/production/peers/testnet-directory.json');
            assert.equal(options.redirect, 'error');
            assert.ok(options.signal instanceof AbortSignal);
            return new Response(${JSON.stringify(JSON.stringify(nodes))});
        };`);
    const result = f.run('fetch');
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), nodes);
});

test('failed fetches emit no partial list and do not change an existing copy', t => {
    const f = fixture(t), path = join(f.dir, 'registry.json');
    const original = JSON.stringify(nodes); writeFileSync(path, original);
    for (const behavior of [
        'throw new Error("private-marker")',
        'return new Response("private-marker", {status: 404})',
        'return new Response("private-marker", {status: 500})',
        'return new Response("not JSON")',
        'return new Response("{}")',
        `return new Response(${JSON.stringify(JSON.stringify([{ ...nodes[0], mycelium: 'true' }]))})`,
        'return new Response(new ReadableStream({ start(c) { c.error(new Error("body interrupted")); } }))',
        'return new Response("[]" + " ".repeat(1048576))',
        'await new Promise((resolve, reject) => options.signal.addEventListener("abort", () => reject(options.signal.reason)))',
    ]) {
        f.mock(`const timeout = AbortSignal.timeout;
            AbortSignal.timeout = () => timeout(20);
            // Keep the fixture alive while testing the unref'ed timeout signal.
            const hold = setTimeout(() => {}, 500);
            globalThis.fetch = async (url, options) => { try { ${behavior}; } finally { clearTimeout(hold); } };`);
        const result = f.run('fetch');
        assert.equal(result.status, 1, result.stderr);
        assert.equal(result.stdout, '');
        assert.ok(!result.stderr.includes('private-marker'));
        assert.equal(readFileSync(path, 'utf8'), original);
    }
    f.mock('globalThis.fetch = async () => new Response("[]");');
    assert.equal(f.run('fetch').status, 0, 'retry recovers without state repair');
});

test('deadline also covers response body reading', t => {
    const f = fixture(t);
    f.mock(`const timeout = AbortSignal.timeout;
        AbortSignal.timeout = () => timeout(20);
        globalThis.fetch = async (url, options) => new Response(new ReadableStream({ start(controller) {
            const hold = setTimeout(() => { controller.enqueue(new TextEncoder().encode('[]')); controller.close(); }, 500);
            options.signal.addEventListener('abort', () => { clearTimeout(hold); controller.error(options.signal.reason); });
        }}));`);
    const result = f.run('fetch');
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stdout, '');
});

test('documented refresh preserves the saved list on failure and replaces it on success', t => {
    const f = fixture(t), saved = join(f.dir, 'testnet-directory.json');
    writeFileSync(saved, JSON.stringify(nodes));
    const originalEntries = readdirSync(f.dir).sort();
    const guide = readFileSync(new URL('../peers/README.md', import.meta.url), 'utf8');
    const shell = guide.match(/```sh\n(# Set this[\s\S]*?)```/)[1]
        .replace('OYA_SOURCE=/path/to/oya-source', 'OYA_SOURCE="$TEST_SOURCE"');
    const run = () => spawnSync('bash', ['-c', shell], { cwd: f.dir, encoding: 'utf8', timeout: 5000,
        env: { ...process.env, TEST_SOURCE: fileURLToPath(new URL('../../../', import.meta.url)),
            NODE_OPTIONS: `--import=${JSON.stringify(join(f.dir, 'fetch.mjs'))}` } });
    f.mock('globalThis.fetch = async () => new Response("failed", {status: 404});');
    const failed = run();
    assert.equal(failed.status, 1);
    assert.match(failed.stderr, /Unable to load peer registry/);
    assert.deepEqual(JSON.parse(readFileSync(saved)), nodes);
    f.mock('globalThis.fetch = async () => new Response("[]");');
    const success = run();
    assert.equal(success.status, 0, success.stderr);
    assert.deepEqual(JSON.parse(readFileSync(saved)), []);
    assert.deepEqual(readdirSync(f.dir).sort(), originalEntries);

    rmSync(saved);
    mkdirSync(saved);
    const blocked = run();
    assert.ok(blocked.status > 0, 'a directory is not a saved registry');
    assert.deepEqual(readdirSync(saved), []);
    assert.deepEqual(readdirSync(f.dir).sort(), originalEntries);

    const target = join(f.dir, 'target');
    rmSync(saved, { recursive: true });
    mkdirSync(target);
    symlinkSync(target, saved);
    const replaced = run();
    assert.equal(replaced.status, 0, replaced.stderr);
    assert.deepEqual(JSON.parse(readFileSync(saved)), []);
    assert.deepEqual(readdirSync(target), []);
});

test('invalid arguments fail without accessing the network', t => {
    const f = fixture(t);
    for (const args of [['unknown'], ['mycelium', 'registry.json'], ['list', 'one', 'two'], ['fetch', 'https://other.example/']]) {
        const result = f.run(...args);
        assert.equal(result.status, 2);
        assert.equal(result.stdout, '');
        assert.match(result.stderr, /Usage:/);
    }
});
