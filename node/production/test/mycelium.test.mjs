import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { publishToIpfs } from '@oyaprotocol/ipfs';
import { createMyceliumCheck } from '../src/mycelium/check.mjs';
import { sendToPeer } from '../src/peers/send.mjs';
import { verifyLedgerSnapshot } from '../src/ledger-evidence.mjs';
import { logCheckpointedCid } from '../src/inbox/processor.mjs';
import { createLocalSigner } from '../src/signer.mjs';
import { services } from './fixtures/mycelium-services.mjs';

async function setup(t) {
    const f = await services(t);
    const dir = await mkdtemp(join(tmpdir(), 'oya-mycelium-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const day = new Date(f.clock.ms).toISOString().slice(0, 10);
    const inputs = { day, roster: f.nodes, sender: f.reporter.address, settings: f.settings };
    const registryFile = join(dir, 'registry.json'), keyFile = join(dir, 'key');
    await writeFile(registryFile, JSON.stringify(f.nodes));
    const saved = node => join(dir, node + '.json');
    async function submit(check) {
        await writeFile(keyFile, f.reporter.privateKey, { flag: 'wx', mode: 0o600 });
        for (const { text, nodeAddress } of check.signals) {
            const textFile = join(dir, nodeAddress + '.txt');
            await writeFile(textFile, text);
            const response = await sendToPeer({ registryFile, nodeAddress, keyFile, textFile, outputFile: saved(nodeAddress) });
            assert.equal(response.outcome, 'admitted');
        }
        await rm(keyFile);
    }
    return { f, dir, inputs, saved, submit };
}

test('registry designation is required before the check can prepare signals, including a self-signal', async t => {
    const { f, inputs } = await setup(t);
    const local = createMyceliumCheck(inputs);
    assert.equal(new Set(local.signals.map(p => p.text)).size, 3);
    assert.ok(local.signals.some(p => p.nodeAddress === inputs.sender.toLowerCase()));
    for (const marker of [false, undefined, 'true', null]) {
        const roster = inputs.roster.map(({ mycelium, ...record }) => marker === undefined ? record : { ...record, mycelium: marker });
        assert.throws(() => createMyceliumCheck({ ...inputs, roster }));
    }
    assert.throws(() => createMyceliumCheck({ ...inputs, sender: f.nodes[1].nodeAddress }), /not designated/);
    assert.throws(() => createMyceliumCheck({ ...inputs, day: '2030-02-31' }));
    assert.equal(f.submissions.length, 0);
    assert.equal(f.broadcasts.length, 0);
});

test('a missing saved request is unconfirmed and cancellation stops the snapshot without sending', async t => {
    const { f, inputs } = await setup(t);
    const check = createMyceliumCheck(inputs);
    const result = await check.report(() => null, AbortSignal.timeout(1000));
    assert.deepEqual(result.validated, []);
    assert.deepEqual(result.unconfirmed, check.signals.map(p => ({ node: p.nodeAddress, status: 'no_saved_job' })));
    await assert.rejects(check.report(() => assert.fail('read after cancellation'), AbortSignal.abort()), { name: 'AbortError' });
    assert.equal(f.polls.length, 0); assert.equal(f.submissions.length, 0); assert.equal(f.broadcasts.length, 0);
});

test('missing and damaged files leave other receivers independently verifiable', async t => {
    const { f, inputs, saved, submit } = await setup(t);
    const check = createMyceliumCheck(inputs);
    await submit(check);
    const [valid, missing, damaged] = check.signals;
    await rm(saved(missing.nodeAddress));
    await writeFile(saved(damaged.nodeAddress), '{');
    const reordered = createMyceliumCheck({ ...inputs, roster: [...inputs.roster.slice(1), inputs.roster[0]] });
    const report = await reordered.report(saved, AbortSignal.timeout(10000));
    assert.deepEqual(report.unconfirmed, [missing, damaged].map(p => ({ node: p.nodeAddress, status: 'invalid_saved_job' })));
    const { transactionHash } = [...f.jobs.values()].find(({ job }) => job.target === f.targets.correct).result;
    assert.deepEqual(report.validated, [{ node: valid.nodeAddress, tx: transactionHash }]);
    assert.equal(f.polls.length, 1);
});

test('one daily list, read back from its Ledger entry, excludes a real log for the wrong signed message', async t => {
    const { f, dir, inputs, saved, submit } = await setup(t);
    const check = createMyceliumCheck(inputs);
    await submit(check);
    const snapshot = () => createMyceliumCheck(inputs).report(saved, AbortSignal.timeout(10000));
    const report = await snapshot();
    const result = target => [...f.jobs.values()].find(({ job }) => job.target === f.targets[target]).result;
    assert.equal(result('wrong').status, 'logged');
    assert.ok(f.receipts.has(result('wrong').transactionHash), 'wrong message has a real fixture receipt');
    assert.deepEqual(report.validated, [{ node: check.signals[0].nodeAddress, tx: result('correct').transactionHash }]);
    assert.deepEqual(report.unconfirmed, [{ node: check.signals[1].nodeAddress, status: 'published' },
        { node: check.signals[2].nodeAddress, status: 'evidence_mismatch' }]);
    assert.equal(JSON.stringify(report).includes(result('wrong').transactionHash), false);
    const content = JSON.stringify(report);
    const { cid } = await publishToIpfs({ config: f.config.ipfs, fetch: f.transport, content,
        filename: 'mycelium.json', mediaType: 'application/json' });
    const txFile = join(dir, 'report-transaction.json');
    const signer = createLocalSigner(f.reporter.privateKey);
    const save = cp => writeFile(txFile, JSON.stringify(cp), { flag: 'wx', mode: 0o600 });
    // The chain mines the report, but the writer loses its broadcast acknowledgement and receipt lookup.
    let lost = false;
    await assert.rejects(logCheckpointedCid({ cid, config: f.config, signer, save, fetch: async (url, req) => {
        const { method } = JSON.parse(req.body);
        if (lost && method === 'eth_getTransactionReceipt') throw new Error('fixture offline');
        const reply = await f.transport(url, req);
        if (method === 'eth_sendRawTransaction') { lost = true; throw new Error('reply lost'); }
        return reply;
    } }));
    assert.ok(lost);
    const { transaction } = JSON.parse(await readFile(txFile));
    const resumed = await logCheckpointedCid({ cid, config: f.config, transaction, fetch: f.transport,
        signer: { address: signer.address, signTransaction: () => assert.fail('signed again') },
        save: () => assert.fail('new transaction checkpoint') });
    assert.equal(resumed.status, 'logged');
    // Start from the entry position and expected sender, not the known CID or an IPFS fixture map.
    const readback = await verifyLedgerSnapshot({ transactionHash: resumed.transactionHash, logIndex: 0,
        nodeAddress: inputs.sender }, f.settings, { returnContent: true });
    assert.equal(readback.report.status, 'verified', readback.report.reason);
    assert.equal(readback.report.checks.cidBinding, 'verified');
    assert.equal(readback.report.cid, cid);
    assert.deepEqual(JSON.parse(readback.content), report);
    assert.deepEqual(await snapshot(), report, 'fresh checker observes the original jobs without a key');
    assert.equal(f.submissions.length, 3);
    assert.equal(f.broadcasts.filter(tx => tx.hash === resumed.transactionHash).length, 1);
    assert.equal(f.broadcasts.length, 3, 'correct receiver, wrong-message receiver, daily report');
});

test('unavailable bytes carry no hash, and a changed saved route is refused before polling it', async t => {
    const { f, inputs, saved, submit } = await setup(t);
    const check = createMyceliumCheck(inputs);
    await submit(check);
    const [first, second] = check.signals;
    f.bytes.delete([...f.jobs.values()].find(j => j.job.target === f.targets.correct).result.cid);
    const report = await check.report(saved, AbortSignal.timeout(10000));
    assert.deepEqual(report.validated, []);
    assert.deepEqual(report.unconfirmed[0], { node: first.nodeAddress, status: 'evidence_unavailable' });
    const original = JSON.parse(await readFile(saved(first.nodeAddress)));
    original.destination.origin = second.origin;
    await writeFile(saved(first.nodeAddress), JSON.stringify(original));
    const before = f.polls.length;
    await assert.rejects(check.report(saved, AbortSignal.timeout(10000)), /does not match/);
    assert.equal(f.polls.length, before);
});
